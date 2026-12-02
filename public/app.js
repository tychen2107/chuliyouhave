import {dateString, offsetDate, nextDate, instant, localInput, labelFields, parseBackup, barcodeKey} from "./model.js";
const $ = selector => document.querySelector(selector);
const storageKey = 'chuliyou-inventory-v1';
function legacyItems() {
  try { return parseBackup({version: 1, items: JSON.parse(localStorage.getItem(storageKey) || '[]')}); }
  catch { return []; }
}
const localKey = 'chuliyou-inventory-v2-local';
function localItems() {
  try { return parseBackup(JSON.parse(localStorage.getItem(localKey))) ; }
  catch { return legacyItems(); }
}
let items = localItems();
let cloud;
let uid;
let unwatch;
let synced = false;
let busy = false;
let editing;
let stream;
let frame;
let scanning = false;

function save(next) {
  try {
    localStorage.setItem(localKey, JSON.stringify({version: 2, items: next}));
  } catch {
    $('#status').textContent = '儲存失敗，請檢查瀏覽器剩餘空間。';
    return false;
  }
  items = next;
  $('#status').textContent = '';
  render();
  return true;
}

async function change(id, transform, importing = false) {
  const account = uid;
  try {
    if (account) {
      if (!synced) throw new Error('請先連線並完成雲端同步。');
      return await cloud.mutate(account, id, transform, importing);
    }
    const next = structuredClone(items);
    const index = next.findIndex(item => item.id === id);
    const after = transform(next[index]);
    if (after?.code && next.some(item => barcodeKey(item.code) === barcodeKey(after.code) && item.id !== id)) throw new Error('這個條碼已經登錄。');
    if (index < 0 && after) next.push(after);
    else if (index >= 0 && after) next[index] = after;
    else if (index >= 0) next.splice(index, 1);
    return save(next);
  } catch (error) {
    $('#status').textContent = error.code ? cloudMessage(error) : error.message;
    if (!importing) alert($('#status').textContent);
    return false;
  }
}

function update(id, callback) {
  return change(id, item => {
    if (!item) throw new Error('備品已在其他裝置移除。');
    callback(item);
    return item;
  });
}

function node(tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(text, action) {
  const element = node('button', text);
  element.type = 'button';
  element.onclick = action;
  return element;
}

function edit(item, code = '') {
  editing = item;
  const form = $('#form');
  form.reset();
  form.querySelector(".primary").disabled = false;
  $("#readLabel").disabled = false;
  $('#ocrResult').hidden = true;
  $('#ocrStatus').textContent = '';
  $('#editorTitle').textContent = item ? '編輯備品' : '新增備品';
  form.elements.namedItem('title').value = item?.title || '';
  form.elements.namedItem('code').value = item?.code || code;
  form.elements.namedItem('spec').value = item?.spec || '';
  $('#batchfields').hidden = Boolean(item);
  form.elements.quantity.disabled = Boolean(item);
  mountReminders(form.querySelector('.reminderEditor'));
  $('#editor').showModal();
}

function reminderLine(parent, label, date) {
  if (date) parent.append(node('p', label + new Date(date).toLocaleString('zh-TW')));
}

function render() {
  const list = $('#inventory');
  const due = $('#due');
  list.replaceChildren();
  due.replaceChildren();
  const now = Date.now();
  const query = $('#search').value.trim().toLowerCase();
  for (const item of items) {
    for (const batch of item.batches) {
      for (const reminder of batch.reminders) {
        if (batch.quantity && !reminder.done && Date.parse(reminder.at) <= now) {
          due.append(node('p', item.title + '｜效期提醒 ' + new Date(reminder.at).toLocaleString('zh-TW')),
            button('確認', () => update(item.id, record => {
              const current = record.batches.find(entry => entry.id === batch.id)?.reminders.find(r => r.id === reminder.id);
              if (current) current.done = true;
            })));
        }
      }
    }
    if (item.replacement && Date.parse(item.replacement.next) <= now) {
      due.append(node('p', item.title + '｜該更換了'), button('稍後更換', () => $('#later-' + item.id).showModal()), button('已更換', () => renew(item)));
    }
    const matches = item.title.toLowerCase().includes(query) || item.code.includes(query);
    const card = node('article');
    card.id = 'item-' + item.id;
    card.append(node('h2', item.title), node('p', [item.spec, item.code].filter(Boolean).join(' · ')));
    if (item.photo) {
      const img = node('img');
      img.src = item.photo;
      img.alt = item.title;
      card.append(img);
    }
    const stock = item.batches.reduce((sum, batch) => sum + batch.quantity, 0);
    card.append(node('p', '未拆庫存 ' + stock));
    const actions = node('div');
    actions.className = 'actions';
    actions.append(button('補貨', () => $('#restock-' + item.id).showModal()), button('編輯', () => edit(item)), button('移除', () => {
      if (confirm('移除這項備品及它的提醒？')) change(item.id, () => null);
    }));
    card.append(actions);
    for (const batch of item.batches) {
      const row = node('section');
      row.append(node('p', '剩 ' + batch.quantity + '｜' + (batch.expiry ? '效期 ' + batch.expiry : '未填效期')));
      for (const reminder of batch.reminders.filter(r => !r.done)) reminderLine(row, '提醒時間 ', reminder.at);
      row.append(button('編輯批次與提醒', () => editBatch(item, batch)));
      if (batch.quantity > 0) row.append(button('開封使用', () => update(item.id, record => { const current = record.batches.find(entry => entry.id === batch.id);
        if (current?.quantity > 0) current.quantity--; })));
      card.append(row);
    }
    reminderLine(card, '下次更換提醒 ', item.replacement?.next);
    card.append(button('設定更換提醒', () => $('#replace-' + item.id).showModal()));
    if (item.replacement) card.append(button('已更換', () => renew(item)), button('稍後更換', () => $('#later-' + item.id).showModal()),
      button('取消更換提醒', () => { if (confirm('取消這項更換提醒？')) update(item.id, record => { record.replacement = null; }); }));
    card.append(
      inputDialog('restock-' + item.id, '補貨', '<label>數量<input name="quantity" type="number" min="1" max="99999" value="1" required></label><label>本批效期<input name="expiry" type="date"></label><div class="reminderEditor"></div>', data => {
        const batch = makeBatch(data);
        return update(item.id, record => { record.batches.push(batch); });
      }),
      inputDialog('replace-' + item.id, '設定更換提醒', '<label>開始使用日<input name="start" type="date" required></label><label>間隔<input name="interval" type="number" min="1" max="3650" required value="3"></label><label>單位<select name="unit"><option value="months">月</option><option value="days">天</option></select></label><label>提醒時間<input name="time" type="time" value="09:00" required></label>', data =>
        update(item.id, record => {
          record.replacement = {start: data.get('start'), interval: Number(data.get('interval')), unit: data.get('unit'), time: data.get('time')};
          record.replacement.next = nextDate(record.replacement);
        })),
      inputDialog('later-' + item.id, '稍後更換', '<label>再次提醒時間<input name="next" type="datetime-local" required></label>', data => {
        if (Date.parse(data.get('next')) <= Date.now()) { alert('請設定未來的時間。'); return false; }
        return update(item.id, record => { if (!record.replacement) throw new Error('這項更換提醒已取消。');
          record.replacement.next = instant(data.get('next'));
          record.replacement.sent = false; });
      })
    );
    card.hidden = !matches;
    list.append(card);
  }
  due.hidden = !due.childElementCount;
  if (![...list.children].some(card => !card.hidden)) list.append(node('p', query ? '找不到符合的備品。' : '還沒有備品。掃條碼或新增第一項。'));
}

function inputDialog(id, title, fields, submit) {
  const dialog = node('dialog');
  dialog.id = id;
  const form = node('form');
  form.append(node('h2', title));
  form.insertAdjacentHTML('beforeend', fields);
  const submitButton = node('button', '儲存');
  submitButton.className = 'primary';
  form.append(submitButton, button('取消', () => dialog.close()));
  const reminders = form.querySelector('.reminderEditor');
  if (reminders) mountReminders(reminders);
  form.onsubmit = async event => {
    event.preventDefault();
    submitButton.disabled = true;
    try { if (await submit(new FormData(form))) dialog.close(); }
    catch (error) { alert(error.message); }
    finally { submitButton.disabled = false; }
  };
  dialog.addEventListener('close', refresh);
  dialog.append(form);
  return dialog;
}

function renew(item) {
  const dialog = inputDialog('renew-editor', '記錄已更換',
    '<label>實際更換日<input name="actual" type="date" required></label><label id="takeStockLabel"><span>從未拆庫存扣 1 件</span><input name="takeStock" type="checkbox"></label>',
    data => update(item.id, record => {
      if (!record.replacement || record.replacement.next !== item.replacement.next) throw new Error('更換紀錄已更新，請重新確認。');
      record.replacement.start = data.get('actual');
      record.replacement.sent = false;
      record.replacement.next = nextDate(record.replacement);
      if (data.has('takeStock')) {
        const batch = record.batches.filter(entry => entry.quantity > 0)
          .sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'))[0];
        if (!batch) throw new Error('這項備品已無未拆庫存。');
        batch.quantity--;
      }
    }));
  const form = dialog.querySelector('form');
  form.elements.actual.value = form.elements.actual.max = dateString(new Date());
  if (!item.batches.some(batch => batch.quantity > 0)) {
    form.elements.takeStock.disabled = true;
    dialog.querySelector('#takeStockLabel').hidden = true;
  }
  document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); refresh(); });
  dialog.showModal();
}

function mountReminders(container, reminders = []) {
  container.replaceChildren();
  const add = value => {
    const row = node('div');
    const label = node('label', '提醒日期與時間');
    const input = node('input');
    input.type = 'datetime-local';
    input.name = 'reminder';
    input.value = value;
    input.required = true;
    label.append(input);
    row.append(label, button('移除這筆提醒', () => row.remove()));
    container.insertBefore(row, actions);
  };
  const actions = node('div');
  actions.className = 'actions';
  const days = node('input');
  days.type = 'number';
  days.min = '0';
  days.max = '3650';
  days.value = '7';
  const daysLabel = node('label', '到期前幾天');
  daysLabel.append(days);
  const time = node('input');
  time.type = 'time';
  time.value = '09:00';
  const timeLabel = node('label', '快速提醒時間');
  timeLabel.append(time);
  actions.append(button('新增自訂提醒', () => add('')), daysLabel, timeLabel,
    button('加入到期前提醒', () => {
      const expiry = container.closest('form').elements.expiry.value;
      if (!expiry || !days.value || !days.checkValidity() || !time.value) return alert('請填效期、有效天數與時間。');
      add(offsetDate(expiry, -Number(days.value)) + 'T' + time.value);
    }));
  container.append(actions);
  reminders.filter(r => !r.done).forEach(r => add(localInput(r.at)));
}

function makeBatch(data, original) {
  const previous = new Map(original?.reminders.filter(r => !r.done).map(r => [r.at, r]));
  // Keep multiple configured times but coalesce exact duplicates.
  const times = [...new Set(data.getAll('reminder').map(instant))];
  return {
    id: original?.id || crypto.randomUUID(), quantity: Number(data.get('quantity')), expiry: data.get('expiry'),
    reminders: times.map(at => previous.get(at) || {id: crypto.randomUUID(), at, done: false, sent: false})
  };
}

function editBatch(item, batch) {
  const dialog = inputDialog('batch-editor', '編輯批次與提醒',
    '<label>未拆數量<input name="quantity" type="number" min="0" max="99999" required></label><label>效期<input name="expiry" type="date"></label><div class="reminderEditor"></div>',
    data => {
      const next = makeBatch(data, batch);
      return update(item.id, record => {
        const current = record.batches.find(entry => entry.id === batch.id);
        const reminderVersion = reminders => reminders.map(({id, at}) => id + at).join('|');
        if (!current || current.quantity !== batch.quantity || current.expiry !== batch.expiry ||
            reminderVersion(current.reminders) !== reminderVersion(batch.reminders)) throw new Error('批次已在其他裝置更新，請重新開啟。');
        const reminders = next.reminders.flatMap(r => {
          const latest = current.reminders.find(entry => entry.id === r.id);
          return latest?.done ? [] : [latest || r];
        });
        Object.assign(current, {...next, reminders});
      });
    });
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  form.elements.quantity.value = batch.quantity;
  form.elements.expiry.value = batch.expiry;
  mountReminders(form.querySelector('.reminderEditor'), batch.reminders);
  dialog.addEventListener('close', () => { dialog.remove(); refresh(); });
  dialog.showModal();
}

async function readPhoto(file) {
  if (!file?.size) return '';
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 850 / Math.max(img.width, img.height));
  const canvas = node('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  const jpeg = canvas.toDataURL('image/jpeg', 0.8);
  return jpeg.length <= 450000 ? jpeg : canvas.toDataURL('image/jpeg', 0.58);
}

$('#form').onsubmit = async event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const current = editing;
  const code = data.get('code').trim();
  const title = data.get('title').trim();
  if (!title) return;
  if (code && items.some(item => barcodeKey(item.code) === barcodeKey(code) && item.id !== current?.id)) {
    alert('這個條碼已經登錄。');
    return;
  }
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const photo = await readPhoto(data.get('photo'));
    if (!$('#editor').open || editing !== current) return;
    const id = current?.id || crypto.randomUUID();
    const batch = current ? null : makeBatch(data);
    const saved = await change(id, existing => {
      if (current && !existing) throw new Error('備品已在其他裝置移除。');
      return {id, title, code, spec: data.get('spec').trim(), photo: photo || existing?.photo || '',
        batches: existing?.batches || [batch], replacement: existing?.replacement || null};
    });
    if (saved) $('#editor').close();
  } catch {
    alert('無法讀取這張照片，請改用 JPG 或 PNG。');
  } finally {
    submit.disabled = false;
  }
};

function lookup(code) {
  $('#camera').close();
  const item = items.find(entry => barcodeKey(entry.code) === barcodeKey(code));
  if (item) {
    $('#search').value = item.code;
    render();
    $('#item-' + item.id)?.scrollIntoView();
  } else {
    edit(null, code);
  }
}

$('#scan').onclick = async () => {
  const camera = $('#camera');
  camera.showModal();
  $('#barcodeForm').reset();
  if (!navigator.mediaDevices?.getUserMedia) {
    $('#cameraStatus').textContent = '這個瀏覽器目前無法自動掃碼，仍可輸入包裝上的條碼。';
    return;
  }
  scanning = true;
  $('#cameraStatus').textContent = '將包裝條碼對準相機。';
  try {
    const newStream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: 'environment'}}, audio: false});
    if (!camera.open) { newStream.getTracks().forEach(track => track.stop()); return; }
    stream = newStream;
    const video = camera.querySelector('video');
    video.srcObject = stream;
    await video.play();
    const loop = async () => {
      if (!scanning) return;
      const code = await detectCode(video).catch(() => '');
      if (scanning && code && camera.open) lookup(code);
      else if (scanning) frame = setTimeout(loop, 220);
    };
    loop();
  } catch {
    $('#cameraStatus').textContent = '無法開啟相機，請檢查權限，或手動輸入條碼。';
  }
};

$('#camera').onclose = () => {
  scanning = false;
  clearTimeout(frame);
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  $('#camera video').srcObject = null;
};
$('#barcodeForm').onsubmit = event => {
  event.preventDefault();
  lookup(new FormData(event.currentTarget).get('barcode'));
};
document.querySelectorAll('[data-close]').forEach(element => { element.onclick = () => element.closest('dialog').close(); });
$('#add').onclick = () => edit();
$('#search').oninput = render;
$('#export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({version: 2, items: items.map(({nextPushAt, ...item}) => item)})], {type: 'application/json'}));
  const link = node('a');
  link.href = url;
  link.download = '厝裡有_備份_' + dateString(new Date()) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('#import').onclick = () => $('#backup').click();

async function mergeBackup(incoming) {
  if (busy) return;
  const account = uid;
  if (!confirm('將備份合併到' + (account ? '目前登入的帳號' : '本機') + '？相同條碼或資料識別碼會略過。')) return;
  busy = true;
  let added = 0;
  try {
    for (const item of incoming) {
      if (uid !== account) break;
      if (items.some(old => old.id === item.id || (item.code && barcodeKey(old.code) === barcodeKey(item.code)))) continue;
      if (await change(item.id, () => item, true)) added++;
    }
    $('#status').textContent = '已新增 ' + added + ' 筆，其餘 ' + (incoming.length - added) + ' 筆已略過或未寫入。原備份仍可重試。';
  } finally { busy = false; }
}

$('#backup').onchange = async event => {
  const input = event.target;
  try {
    if (input.files.length) await mergeBackup(parseBackup(JSON.parse(await input.files[0].text())));
  } catch {
    $('#status').textContent = '無法匯入，請選擇厝裡有匯出的 JSON 備份。';
  } finally { input.value = ''; }
};

function refresh() {
  if (!document.querySelector('dialog[open]')) render();
}

$('#editor').addEventListener('close', refresh);
render();
setInterval(refresh, 60000);
const registration = 'serviceWorker' in navigator ? navigator.serviceWorker.register('./sw.js') : null;
registration?.catch(() => { $('#status').textContent = '安裝元件載入失敗，請重新整理。'; });

let nativeDetector;
async function detectCode(source) {
  if ('BarcodeDetector' in globalThis) {
    try {
      nativeDetector ??= new BarcodeDetector();
      const results = await nativeDetector.detect(source);
      const match = results.find(result => /^\d{8,14}$/.test(result.rawValue));
      if (match) return match.rawValue;
    } catch { /* Use the bundled decoder when the native decoder fails. */ }
  }
  const zxing = globalThis.ZXing;
  if (!zxing) return '';
  const width = source.videoWidth || source.width;
  const height = source.videoHeight || source.height;
  if (!width || !height) return '';
  const canvas = node('canvas');
  const ratio = Math.min(1, 1800 / Math.max(width, height));
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const reader = new zxing.MultiFormatReader();
  try {
    const luminance = new zxing.HTMLCanvasElementLuminanceSource(canvas);
    const result = reader.decode(new zxing.BinaryBitmap(new zxing.HybridBinarizer(luminance))).getText();
    return /^\d{8,14}$/.test(result) ? result : '';
  } catch { return ''; }
}

$('#publicLookup').onclick = async () => {
  const form = $('#form');
  const code = form.elements.code.value.trim();
  const status = $('#ocrStatus');
  if (!/^\d{8,14}$/.test(code)) {
    status.textContent = '請先掃描或輸入條碼。';
    return;
  }
  const control = $('#publicLookup');
  control.disabled = true;
  status.textContent = '正在查詢公開商品資料…';
  const isCurrent = () => $('#editor').open && form.elements.code.value.trim() === code;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const url = 'https://world.openproductsfacts.org/api/v2/product/' + code +
      '.json?fields=product_name_zh,product_name,quantity';
    const response = await fetch(url, {
      signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: {'X-User-Agent': 'Chuliyou/1.0 (https://github.com/tychen2107/chuliyouhave)'}
    });
    if (!isCurrent()) return;
    const product = response.ok ? (await response.json()).product : null;
    if (!isCurrent()) return;
    const name = product?.product_name_zh || product?.product_name;
    const spec = product?.quantity;
    if (typeof name === 'string' && !form.elements.title.value) form.elements.title.value = name.slice(0, 120);
    if (typeof spec === 'string' && !form.elements.spec.value) form.elements.spec.value = spec.slice(0, 500);
    status.textContent = name || spec ? '已取回公開資料，請核對內容及本批效期。' : '公開資料沒有這項商品，仍可拍背標辨識或直接輸入。';
  } catch {
    if (isCurrent()) status.textContent = '公開商品服務暫時無法查詢，仍可拍背標辨識或直接輸入。';
  } finally {
    clearTimeout(timer);
    control.disabled = false;
  }
};

let ocrLibrary;
function loadOCR() {
  ocrLibrary ??= new Promise((resolve, reject) => {
    const script = node('script');
    script.src = './vendor/tesseract.min.js';
    script.onload = () => resolve(globalThis.Tesseract);
    script.onerror = () => { ocrLibrary = null; script.remove(); reject(new Error('OCR unavailable')); };
    document.head.append(script);
  });
  return ocrLibrary;
}

const photoPicker = $('#form').elements.photo;
const cameraPicker = $('#capturePhoto');
$('#takePhoto').onclick = () => cameraPicker.click();
cameraPicker.onchange = () => {
  if (!cameraPicker.files.length) return;
  const photo = new DataTransfer();
  photo.items.add(cameraPicker.files[0]);
  photoPicker.files = photo.files;
  cameraPicker.value = '';
};

const cropDialog = $('#labelCrop');
const cropPreview = cropDialog.querySelector('canvas');
const cropControl = $('#readCrop');
let cropPhoto;
let cropSource;
let cropStart;
let cropBox;
let cropPointer;

function paintCrop() {
  const ctx = cropPreview.getContext('2d');
  ctx.clearRect(0, 0, cropPreview.width, cropPreview.height);
  ctx.drawImage(cropSource, 0, 0);
  if (cropBox) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 5;
    ctx.strokeRect(...cropBox);
    ctx.strokeStyle = '#345425';
    ctx.lineWidth = 2;
    ctx.strokeRect(...cropBox);
  }
}

function cropPoint(event) {
  const box = cropPreview.getBoundingClientRect();
  const x = (event.clientX - box.left) * cropPreview.width / box.width;
  const y = (event.clientY - box.top) * cropPreview.height / box.height;
  return [Math.max(0, Math.min(x, cropPreview.width)), Math.max(0, Math.min(y, cropPreview.height))];
}

cropPreview.onpointerdown = event => {
  if (cropPointer !== undefined) return;
  cropPointer = event.pointerId;
  cropPreview.setPointerCapture(cropPointer);
  cropStart = cropPoint(event);
  cropBox = null;
  cropControl.disabled = true;
  paintCrop();
};
cropPreview.onpointermove = event => {
  if (event.pointerId !== cropPointer) return;
  const [x, y] = cropPoint(event);
  const [startX, startY] = cropStart;
  cropBox = [Math.min(x, startX), Math.min(y, startY), Math.abs(x - startX), Math.abs(y - startY)];
  cropControl.disabled = cropBox[2] < 12 || cropBox[3] < 12;
  paintCrop();
};
cropPreview.onpointerup = cropPreview.onpointercancel = event => {
  if (event.pointerId === cropPointer) cropPointer = undefined;
};
cropDialog.addEventListener('close', () => {
  cropSource = cropPhoto = cropBox = cropStart = cropPointer = undefined;
  cropControl.disabled = true;
});

$('#focusLabel').onclick = async () => {
  const form = $('#form');
  const photo = form.elements.photo.files[0];
  if (!photo) { $('#ocrStatus').textContent = '請先拍攝或選擇包裝照片。'; return; }
  let bitmap;
  try {
    bitmap = await createImageBitmap(photo);
    if (!$('#editor').open || form.elements.photo.files[0] !== photo || cropDialog.open) return;
    cropPhoto = photo;
    const ratio = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    cropSource = node('canvas');
    cropSource.width = cropPreview.width = Math.round(bitmap.width * ratio);
    cropSource.height = cropPreview.height = Math.round(bitmap.height * ratio);
    cropSource.getContext('2d').drawImage(bitmap, 0, 0, cropSource.width, cropSource.height);
    cropControl.disabled = true;
    cropBox = null;
    paintCrop();
    cropDialog.showModal();
  } catch {
    $('#ocrStatus').textContent = '無法讀取照片，請改用 JPG 或 PNG。';
  } finally {
    bitmap?.close();
  }
};

function enhancedCrop(source, region) {
  const [x, y, width, height] = region;
  const out = node('canvas');
  const scale = Math.min(3, 2200 / Math.max(width, height));
  out.width = Math.round(width * scale);
  out.height = Math.round(height * scale);
  const ctx = out.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(source, x, y, width, height, 0, 0, out.width, out.height);

  // The red channel darkens blue printing. Stretch contrast only inside the selected area.
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const data = image.data;
  const counts = new Uint32Array(256);
  for (let index = 0; index < data.length; index += 4) counts[data[index]]++;
  const cutoff = data.length / 400;
  let low = 0;
  let high = 255;
  for (let count = counts[low]; low < 255 && count < cutoff;) count += counts[++low];
  for (let count = counts[high]; high > low && count < cutoff;) count += counts[--high];
  const stretch = 255 / Math.max(1, high - low);
  for (let index = 0; index < data.length; index += 4) {
    const value = (data[index] - low) * stretch;
    data[index] = data[index + 1] = data[index + 2] = value;
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

cropControl.onclick = () => {
  if (cropControl.disabled || !cropSource || !cropBox) return;
  const photo = cropPhoto;
  const image = enhancedCrop(cropSource, cropBox);
  cropDialog.close();
  void recognizeLabel(photo, image);
};

$('#readLabel').onclick = () => recognizeLabel($('#form').elements.photo.files[0]);

async function recognizeLabel(photo, focusedImage) {
  const form = $('#form');
  const status = $('#ocrStatus');
  if (!photo) { status.textContent = '請先拍攝或選擇包裝照片。'; return; }
  const control = $('#readLabel');
  if (control.disabled) return;
  control.disabled = $('#focusLabel').disabled = true;
  form.querySelector('.primary').disabled = true;
  status.textContent = '正在辨識包裝文字，首次需下載語言模型。';
  let worker;
  const matchesPhoto = () => $('#editor').open && form.elements.photo.files[0] === photo;
  const barcodeResult = (async () => {
    const bitmap = await createImageBitmap(photo);
    try { return await detectCode(bitmap); }
    finally { bitmap.close(); }
  })().catch(() => '');
  void barcodeResult.then(code => {
    if (!code || !matchesPhoto()) return;
    if (!form.elements.code.value) form.elements.code.value = code;
  });
  try {
    const library = await loadOCR();
    const vendor = new URL('./vendor/', location.href);
    worker = await library.createWorker(['chi_tra', 'eng'], 1, {
      workerPath: new URL('worker.min.js', vendor).href,
      corePath: new URL('tesseract-core-lstm.wasm.js', vendor).href,
      langPath: new URL('lang/', vendor).href,
      legacyCore: false,
      legacyLang: false
    });
    const result = await worker.recognize(focusedImage || photo);
    if (!matchesPhoto()) return;
    const raw = result.data.text.trim();
    $('#ocrText').value = raw;
    $('#ocrResult').hidden = false;
    const {title, spec, expiry} = labelFields(raw);
    const fields = form.elements;
    if (title && !fields.title.value) fields.title.value = title.slice(0, 120);
    if (spec && !fields.spec.value) fields.spec.value = spec.slice(0, 500);
    if (expiry && !editing && !fields.expiry.value) fields.expiry.value = expiry;
    status.textContent = title || spec || expiry
      ? '請核對辨識欄位；無法確認的效期可以留空。'
      : '未能辨識品名、規格或效期。可手動填寫，或將背標文字拍清楚後重試。';
  } catch {
    if (matchesPhoto()) status.textContent = '文字辨識未完成，可以手動填寫或換張照片再試。';
  } finally {
    await barcodeResult;
    await worker?.terminate().catch(() => {});
    control.disabled = $('#focusLabel').disabled = false;
    form.querySelector('.primary').disabled = false;
  }
};

function cloudMessage(error) {
  return ({
    'auth/invalid-credential': 'Email 或密碼不正確。',
    'auth/email-already-in-use': '這個 Email 已註冊，請登入或重設密碼。',
    'auth/account-exists-with-different-credential': '這個 Email 已用其他方式登入，請使用原本的登入方式。',
    'auth/popup-closed-by-user': 'Google 登入視窗已關閉。',
    'auth/popup-blocked': '瀏覽器封鎖登入視窗，請允許彈出視窗或使用 Email。',
    'auth/network-request-failed': '網路連線失敗，請稍後再試。',
    'auth/unauthorized-domain': '目前網址未獲 Firebase 授權。',
    'permission-denied': '雲端拒絕存取，請確認已發布厝裡有的 Firestore 規則。',
    'unavailable': '雲端暫時無法連線，請稍後再試。'
  })[error.code] || (error.code ? '帳號或同步操作失敗（' + error.code + '）。' : error.message);
}

const authStatus = $('#accountStatus');
async function authAction(action) {
  if (!cloud) return;
  const controls = [...$('#account').querySelectorAll('button')];
  controls.forEach(control => { control.disabled = true; });
  try { await action(); }
  catch (error) { authStatus.textContent = cloudMessage(error); }
  finally { controls.forEach(control => { control.disabled = false; }); }
}

$('#authForm').onsubmit = event => {
  event.preventDefault();
  const {email, password} = event.currentTarget.elements;
  const action = event.submitter?.value || 'login';
  authAction(async () => {
    if (action === 'reset') {
      await cloud.reset(email.value.trim());
      authStatus.textContent = '若此信箱已註冊，請查看密碼重設郵件。';
      return;
    }
    if (password.value.length < 6) throw new Error('請輸入至少 6 個字元的密碼。');
    await cloud[action](email.value.trim(), password.value);
  });
};
$('#google').onclick = () => authAction(() => cloud.google());

const pushTokenKey = 'chuliyou-device-push';
const deviceToken = () => {
  try { return JSON.parse(localStorage.getItem(pushTokenKey)); }
  catch { return null; }
}

async function disconnectPush() {
  const saved = deviceToken();
  if (saved?.uid !== uid) return;
  // Unsubscribe locally even when the server is unreachable.
  const worker = await registration?.catch(() => null);
  const subscription = await worker?.pushManager.getSubscription();
  if (subscription) await subscription.unsubscribe();
  localStorage.removeItem(pushTokenKey);
  void cloud.removeDevice(saved.uid, saved.id).catch(() => {});
}

$('#logout').onclick = () => authAction(async () => {
  await disconnectPush();
  await cloud.logout();
});

$('#push').onclick = () => authAction(async () => {
  if (!uid) return;
  const account = uid;
  if (deviceToken()?.uid === account) {
    await disconnectPush();
    $('#push').textContent = '啟用這台裝置的推播';
    authStatus.textContent = '這台裝置的推播已關閉。';
    return;
  }
  if (!registration || !('PushManager' in globalThis) || !('Notification' in globalThis)) {
    throw new Error('此瀏覽器不支援推播。iPhone 請先用 Safari 加入主畫面，再從圖示開啟。');
  }
  if (await Notification.requestPermission() !== 'granted') throw new Error('尚未允許通知，請查看手機或瀏覽器的通知權限。');
  const key = await cloud.pushKey();
  const active = await navigator.serviceWorker.ready;
  let subscription = await active.pushManager.getSubscription();
  if (subscription) await subscription.unsubscribe();
  subscription = await active.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: key});
  const id = crypto.randomUUID();
  try {
    if (uid !== account) throw new Error('登入帳號已切換。');
    await cloud.addDevice(account, id, subscription.toJSON());
    localStorage.setItem(pushTokenKey, JSON.stringify({uid: account, id}));
  } catch (error) {
    await subscription.unsubscribe().catch(() => {});
    void cloud.removeDevice(account, id).catch(() => {});
    throw error;
  }
  $('#push').textContent = '關閉這台裝置的推播';
  authStatus.textContent = '這台裝置已訂閱效期與更換提醒。';
});

$('#legacy').onclick = () => mergeBackup(localItems());

import('./cloud.js').then(module => {
  cloud = module;
  cloud.watchAuth(user => {
    unwatch?.();
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    uid = user?.uid;
    synced = false;
    $('#authForm').reset();
    $('#signIn').hidden = Boolean(user);
    if (user) $('#signIn').open = false;
    $('#signedIn').hidden = !user;
    $('#search').value = '';
    $('#status').textContent = '';
    items = user ? [] : localItems();
    render();
    if (!user) {
      authStatus.textContent = '目前使用本機庫存。登入後可跨裝置同步。';
      return;
    }
    $('#legacy').hidden = !localItems().length;
    $('#push').textContent = deviceToken()?.uid === uid ? '關閉這台裝置的推播' : '啟用這台裝置的推播';
    const account = uid;
    authStatus.textContent = '正在同步 ' + (user.email || '帳號資料') + '…';
    const checkedQueues = new Set();
    unwatch = cloud.watchItems(account, (data, fromServer) => {
      if (uid !== account) return;
      const connectionChanged = synced !== fromServer;
      synced = fromServer;
      items = data;
      if (fromServer) {
        // Earlier versions stored the schedule on the item itself.
        for (const item of data) {
          if (!Object.hasOwn(item, 'nextPushAt') || checkedQueues.has(item.id)) continue;
          checkedQueues.add(item.id);
          void cloud.migrateQueue(account, item.id).catch(() => checkedQueues.delete(item.id));
        }
      }
      if (connectionChanged || authStatus.textContent.startsWith('正在同步')) {
        authStatus.textContent = (user.email || '已登入') + (fromServer ? '｜已連線同步' : '｜離線，重新連線後可編輯');
      }
      refresh();
    }, error => {
      if (uid !== account) return;
      synced = false;
      authStatus.textContent = cloudMessage(error);
    });
  });
}).catch(() => { authStatus.textContent = '帳號服務載入失敗。仍可使用本機庫存，請連線後重新整理。'; });
