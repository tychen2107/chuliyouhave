import {dateString, offsetDate, nextDate, instant, localInput, categories, itemCategory, recognizedFields, parseBackup, barcodeKey, tones} from "./model.js";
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
const demo = document.documentElement.dataset.preview === 'true';
const localDemoKey = localKey + '-preview';
let items = demo ? demoItems() : localItems();
let reminderTab = '';
let inventoryView = localStorage.getItem('chuliyou-view') === 'list' ? 'list' : 'grid';
const iconGroups = {
  衛生用品: [['紙捲','🧻'],['抽取式衛生紙','🗳️'],['濕紙巾','▣'],['衛生棉','🌷'],['棉花棒','☁️']],
  盥洗用品: [['牙刷','🪥'],['牙膏','🦷'],['洗髮精','🧴'],['沐浴乳','🫧'],['香皂','🧼'],['蓮蓬頭濾芯','🚿'],['牙線盒','◈']],
  保養品: [['乳液','🧴'],['精華滴管','💧'],['面霜罐','🫙'],['面膜','🌿'],['防曬','☀️']],
  保健品: [['維他命瓶','🟠'],['膠囊','💊'],['益生菌','▧'],['發泡錠','🫧']],
  清潔用品: [['洗碗精','🧴'],['噴瓶','💦'],['菜瓜布','🧽'],['洗衣精','🫧'],['垃圾袋','🛍️'],['洗衣膠囊','🫧'],['洗衣槽清潔劑','🧺'],['除濕盒','💧']],
  廚房用品: [['廚房紙巾','🧻'],['保鮮膜','▰'],['夾鏈袋','▱']],
  常溫食品: [['袋裝泡麵','🍜'],['杯麵','🥡'],['罐頭','🥫'],['米袋','🍚'],['零食包','🍪'],['醬料瓶','🫙']],
  冷藏與冷凍食品: [['牛奶','🥛'],['雞蛋','🥚'],['優格','🥣'],['豆腐','◻'],['冷凍水餃','🥟'],['冷凍肉','🥩']],
  家用雜物: [['電池','🔋'],['燈泡','💡'],['黏毛滾輪替芯','▰']],
  寵物用品: [['貓砂袋','🐾'],['飼料袋','🦴'],['尿墊','▤']],
  通用: [['收納盒','📦'],['補充包','🛍️'],['紙盒','📦'],['玻璃罐','🫙']]
};
const icons = new Map(Object.values(iconGroups).flat());
const palette = ['#e8f1e4','#f8e8ee','#f0e8f8','#e8f0fa','#fff0dd','#f4eee2'];
const defaultTones = {'生活用品':0,'個人衛生':0,'衛生用品':0,'保養品':1,'保健品':2,'清潔用品':3,'食品飲料':4,'常溫食品':4,'冷藏／冷凍食品':3};
function toneFor(category) {
  if (!category) return tones[5];
  const explicit = items.find(item => item.category === category && tones.includes(item.categoryTone));
  const hash = Array.from(category).reduce((sum, ch) => sum + ch.codePointAt(0), 0);
  return explicit?.categoryTone || tones[Object.hasOwn(defaultTones, category) ? defaultTones[category] : hash % tones.length];
}
function demoItems() {
  try { const saved = localStorage.getItem(localDemoKey); if (saved) return parseBackup(JSON.parse(saved)); } catch {}
  return [
    ['舒潔抽取衛生紙','生活用品','抽取式衛生紙',4,0,''],
    ['純水濕紙巾','個人衛生','濕紙巾',2,0,7],
    ['無香保濕乳液','保養品','乳液',1,1,''],
    ['維他命 C','保健品','維他命瓶',2,0,3],
    ['香菇雞湯麵','常溫食品','袋裝泡麵',3,0,''],
    ['高麗菜水餃','冷藏／冷凍食品','冷凍水餃',2,0,12],
    ['蓮蓬頭濾芯','生活用品','蓮蓬頭濾芯',2,0,'']
  ].map(([title, category, icon, quantity, refillAt, expiry], index) => ({
    id: crypto.randomUUID(), title, category, icon, refillAt, code:'', spec:'', photo:'',
    batches:[{id:crypto.randomUUID(),quantity,expiry:expiry ? offsetDate(dateString(new Date()),expiry) : '',reminders:[]}],
    replacement:index===6 ? {start:dateString(new Date()),next:new Date().toISOString(),interval:3,unit:'months',time:'09:00'} : null
  }));
}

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
    localStorage.setItem(demo ? localDemoKey : localKey, JSON.stringify({version: 2, items: next}));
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

async function acknowledgeReminder(itemId, batchId, reminderId, control) {
  const account = uid;
  const markDone = item => {
    const reminder = item?.batches.find(batch => batch.id === batchId)?.reminders.find(entry => entry.id === reminderId);
    if (reminder) reminder.done = true;
  };
  control.disabled = true;
  control.textContent = '確認中…';
  if (await update(itemId, markDone)) {
    if (uid !== account) return;
    markDone(items.find(item => item.id === itemId));
    refresh();
    return;
  }
  control.disabled = false;
  control.textContent = '確認';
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
  $('#scanResult').textContent = !item && code ? '找不到已存的商品。你可以拍照辨識品名和規格，或手動填寫。' : '';
  $('#recognitionStatus').textContent = '';
  categoryOptions(form.elements.category, itemCategory(item?.category), true);
  showCustomCategory();
  form.elements.icon.value = icons.has(item?.icon) ? item.icon : "";
  form.elements.refillAt.value = item?.refillAt ?? "";
  $('#editorTitle').textContent = item ? '編輯備品' : '新增備品';
  form.elements.namedItem('title').value = item?.title || '';
  form.elements.namedItem('code').value = item?.code || code;
  form.elements.namedItem('spec').value = item?.spec || '';
  $('#removeCover').hidden = !item?.photo;
  form.elements.stockOnly.checked = item?.stockOnly === true;
  $('#batchfields').hidden = Boolean(item);
  form.elements.quantity.disabled = Boolean(item);
  mountReminders(form.querySelector('.reminderEditor'));
  showStockMode();
  $('#editor').showModal();
}

function showStockMode() {
  const form = $('#form');
  const stockOnly = form.elements.stockOnly.checked;
  $('#initialReminders').hidden = stockOnly;
  for (const input of $('#initialReminders').querySelectorAll('input')) input.disabled = stockOnly;
}
$('#form').elements.stockOnly.onchange = showStockMode;

function deductStock(item) {
  return update(item.id, record => {
    const batch = record.batches.filter(entry => entry.quantity > 0)
      .sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'))[0];
    if (batch) batch.quantity--;
  });
}

function reminderLine(parent, label, date) {
  if (date) parent.append(node('p', label + new Date(date).toLocaleString('zh-TW')));
}

function setInventoryView(view) {
  inventoryView = view;
  localStorage.setItem('chuliyou-view', view);
  $('#inventory').classList.toggle('grid-view', view === 'grid');
  $('#gridView').setAttribute('aria-pressed', String(view === 'grid'));
  $('#listView').setAttribute('aria-pressed', String(view === 'list'));
}

function renderReminders() {
  const today = dateString(new Date());
  const limit = offsetDate(today, 14);
  const now = Date.now();
  const groups = [
    {label:'快到期', rows:[]}, {label:'要補貨', rows:[]}, {label:'該更換', rows:[]}
  ];
  for (const item of items) {
    const stock = item.batches.reduce((sum, batch) => sum + batch.quantity, 0);
    if (item.refillAt != null && stock <= item.refillAt) groups[1].rows.push({item, note:'庫存 ' + stock});
    if (item.stockOnly) continue;
    for (const batch of item.batches.filter(batch => batch.quantity > 0)) {
      const due = batch.reminders.filter(reminder => !reminder.done && Date.parse(reminder.at) <= now);
      if ((batch.expiry && batch.expiry <= limit) || due.length) {
        const note = batch.expiry ? (batch.expiry < today ? '已到期 ' : '效期 ') + batch.expiry : '效期提醒';
        groups[0].rows.push({item,note,sort:batch.expiry || due[0].at,
          actions:due.map(reminder => button('確認', event => acknowledgeReminder(item.id,batch.id,reminder.id,event.currentTarget)))});
      }
    }
    if (item.replacement && Date.parse(item.replacement.next) <= now)
      groups[2].rows.push({item,note:'該更換了',actions:[
        button('稍後更換', () => $('#later-' + item.id).showModal()), button('已更換', () => renew(item))]});
  }
  groups[0].rows.sort((a,b) => a.sort.localeCompare(b.sort));
  const due = $('#due');
  due.replaceChildren();
  $('#tiles').replaceChildren();
  for (const {label, rows} of groups) {
    const tile = button('', () => {
      reminderTab = reminderTab === label ? '' : label;
      renderReminders();
      [...$('#tiles').children].find(child => child.dataset.label === label)?.focus();
    });
    tile.dataset.label = label;
    tile.setAttribute('aria-expanded', String(reminderTab === label));
    tile.setAttribute('aria-controls', 'due');
    tile.append(node('b', rows.length), node('span', label));
    $('#tiles').append(tile);
    if (reminderTab !== label) continue;
    if (!rows.length) due.append(node('p','目前沒有這類提醒。'));
    for (const {item,note,actions} of rows) {
      const row = node('div');
      row.className = 'reminder-row';
      row.append(button(item.title, () => {
        $('#search').value = '';
        $('#categoryFilter').value = '';
        render();
        const card = document.getElementById('item-' + item.id);
        card.querySelector('details').open = true;
        card.scrollIntoView({block:'center'});
      }),node('small', note), ...(actions || []));
      due.append(row);
    }
  }
  due.hidden = !reminderTab;
}

function render() {
  const list = $('#inventory');
  const expanded = new Set([...list.querySelectorAll('.stock-card details[open]')].map(details => details.parentElement.id));
  list.replaceChildren();
  renderReminders();
  const query = $('#search').value.trim().toLowerCase();
  const filter = $('#categoryFilter');
  categoryOptions(filter, filter.value);
  const selectedCategory = filter.value;
  for (const item of items) {
    const category = itemCategory(item.category);
    const matches = (!selectedCategory || selectedCategory === (category ? 'category:' + category : 'uncategorized')) &&
      (item.title.toLowerCase().includes(query) || item.code.includes(query));
    const card = node('article');
    card.id = 'item-' + item.id;
    card.className = 'stock-card';
    const stock = item.batches.reduce((sum, batch) => sum + batch.quantity, 0);
    const details = node('details');
    details.open = expanded.has(card.id);
    const summary = node('summary');
    summary.className = 'stock-summary';
    const thumb = node(item.photo ? 'img' : 'span');
    thumb.className = 'thumb';
    if (item.photo) {
      thumb.src = item.photo;
      thumb.alt = '';
      thumb.loading = 'lazy';
    } else {
      thumb.textContent = icons.get(item.icon) || icons.get('收納盒');
      thumb.setAttribute('aria-hidden','true');
    }
    thumb.style.setProperty('--item-tone',palette[tones.indexOf(toneFor(category))]);
    const description = node('span');
    description.append(node('strong', item.title), node('small', category || '未分類'));
    const count = node('span', '庫存 ' + stock);
    count.className = 'stock-count';
    summary.append(thumb, description, count);
    const detail = node('div');
    detail.className = 'stock-detail';
    if (item.spec || item.code) detail.append(node('p', [item.spec, item.code].filter(Boolean).join(' · ')));
    const actions = node('div');
    actions.className = 'actions';
    const deduct = button('扣 1 件', () => deductStock(item));
    deduct.disabled = stock === 0;
    actions.append(button('補貨', () => $('#restock-' + item.id).showModal()), deduct, button('編輯', () => edit(item)), button('移除', () => {
      if (confirm('移除這項備品及它的提醒？')) change(item.id, () => null);
    }));
    detail.append(actions);
    if (!item.stockOnly) {
      for (const batch of item.batches) {
        const row = node('section');
        row.append(node('p', '剩 ' + batch.quantity + '｜' + (batch.expiry ? '效期 ' + batch.expiry : '未填效期')));
        for (const reminder of batch.reminders.filter(r => !r.done)) reminderLine(row, '提醒時間 ', reminder.at);
        row.append(button('編輯批次與提醒', () => editBatch(item, batch)));
        if (batch.quantity > 0) row.append(button('開封使用', () => update(item.id, record => {
          const current = record.batches.find(entry => entry.id === batch.id);
          if (current?.quantity > 0) current.quantity--;
        })));
        detail.append(row);
      }
      reminderLine(detail, '下次更換提醒 ', item.replacement?.next);
      detail.append(button('設定更換提醒', () => $('#replace-' + item.id).showModal()));
      if (item.replacement) detail.append(button('已更換', () => renew(item)), button('稍後更換', () => $('#later-' + item.id).showModal()),
        button('取消更換提醒', () => { if (confirm('取消這項更換提醒？')) update(item.id, record => { record.replacement = null; }); }));
    }
    details.append(summary, detail);
    card.append(details);
    card.append(
      inputDialog('restock-' + item.id, '補貨', '<label>數量<input name="quantity" type="number" min="1" max="99999" value="1" required></label>' + (item.stockOnly ? '' : '<label>本批效期<input name="expiry" type="date"></label><div class="reminderEditor"></div>'), data => {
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
  if (![...list.children].some(card => !card.hidden)) list.append(node('p', query || selectedCategory ? '找不到符合的備品。' : '還沒有備品。掃條碼或新增第一項。'));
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
    id: original?.id || crypto.randomUUID(), quantity: Number(data.get('quantity')), expiry: data.get('expiry') || '',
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
  try {
    const canvas = node('canvas');
    const ctx = canvas.getContext('2d');
    for (const size of [720, 540, 400, 280, 180]) {
      const scale = Math.min(1, size / Math.max(img.width, img.height));
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const photo = canvas.toDataURL('image/jpeg', 0.72);
      if (photo.length <= 160000 && photo.startsWith('data:image/jpeg;')) return photo;
    }
    throw new Error('無法壓縮照片');
  } finally {
    img.close();
  }
}

$('#form').onsubmit = async event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const current = editing;
  const code = data.get('code').trim();
  const title = data.get('title').trim();
  if (!title) return;
  const choice = data.get('category');
  const category = itemCategory(choice === 'new' ? data.get('customCategory') : choice.slice(9));
  if (choice === 'new' && !category) {
    alert('請輸入分類名稱，最多 24 字。');
    return;
  }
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
    const stockOnly = data.has('stockOnly');
    const saved = await change(id, existing => {
      if (current && !existing) throw new Error('備品已在其他裝置移除。');
      const icon = icons.has(data.get('icon')) ? data.get('icon') : '';
      const categoryTone = category ? (choice === 'new' && tones.includes(data.get('categoryTone')) ? data.get('categoryTone') : toneFor(category)) : '';
      const refillAt = data.get('refillAt') === '' ? null : Number(data.get('refillAt'));
      return {id, title, code, category, stockOnly, icon, categoryTone, refillAt, spec: data.get('spec').trim(),
        photo: photo || (data.has('removePhoto') ? '' : existing?.photo || ''),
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
    $('#categoryFilter').value = '';
    $('#search').value = item.code;
    render();
    const card = $('#item-' + item.id);
    if (card) {
      card.querySelector('details').open = true;
      card.scrollIntoView();
    }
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
function categoryOptions(select, selected, editor = false) {
  const names = new Set([...categories, ...items.map(item => itemCategory(item.category)).filter(Boolean)]);
  select.replaceChildren(new Option(editor ? '未分類' : '全部分類', ''));
  for (const name of names) select.add(new Option(name, 'category:' + name));
  if (editor) {
    select.add(new Option('＋ 新增自訂分類', 'new'));
    select.value = selected ? 'category:' + selected : '';
  } else {
    select.add(new Option('未分類', 'uncategorized'));
    select.value = [...select.options].some(option => option.value === selected) ? selected : '';
  }
}

function showCustomCategory() {
  const form = $('#form');
  const active = form.elements.category.value === 'new';
  $('#customCategoryField').hidden = !active;
  $('#toneField').hidden = !active;
  form.elements.categoryTone.disabled = !active;
  form.elements.customCategory.disabled = !active;
  form.elements.customCategory.required = active;
}
const iconPicker = $('#form').elements.icon;
iconPicker.add(new Option('使用通用收納盒', ''));
for (const [label, options] of Object.entries(iconGroups)) {
  const group = node('optgroup');
  group.label = label;
  for (const [name, symbol] of options) group.append(new Option(symbol + ' ' + name, name));
  iconPicker.append(group);
}
const tonePicker = $('#form').elements.categoryTone;
tonePicker.add(new Option('自動配色', ''));
for (const tone of tones) tonePicker.add(new Option(tone, tone));
$('#gridView').onclick = () => setInventoryView('grid');
$('#listView').onclick = () => setInventoryView('list');
$('#form').elements.category.onchange = showCustomCategory;
$('#categoryFilter').onchange = render;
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
setInventoryView(inventoryView);
render();
setInterval(refresh, 60000);
const registration = !demo && 'serviceWorker' in navigator ? navigator.serviceWorker.register('./sw.js') : null;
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

const photoPicker = $('#ocrPhoto');
function photoCapture(buttonId, cameraId, destination) {
  const camera = $(cameraId);
  $(buttonId).onclick = () => camera.click();
  camera.onchange = () => {
    if (!camera.files.length) return;
    const photo = new DataTransfer();
    photo.items.add(camera.files[0]);
    destination.files = photo.files;
    camera.value = '';
  };
}
photoCapture('#takePhoto', '#capturePhoto', photoPicker);
photoCapture('#takeCover', '#captureCover', $('#form').elements.photo);

$('#readPhoto').onclick = async event => {
  const control = event.currentTarget;
  const photo = photoPicker.files[0];
  const status = $('#recognitionStatus');
  if (!photo) {
    status.textContent = '請先拍攝或選擇商品照片。';
    return;
  }
  const editor = $('#editor');
  const form = $('#form');
  const previousEdit = editing;
  const current = () => editor.open && photoPicker.files[0] === photo && editing === previousEdit;
  control.disabled = true;
  status.textContent = '正在辨識照片…';
  if (demo) {
    status.textContent = '這是版面預覽，部署後可使用照片辨識。';
    control.disabled = false;
    return;
  }
  try {
    const {recognizePhoto} = await import('./paddle-ocr-v5.js');
    const result = recognizedFields(await recognizePhoto(photo));
    if (!current()) return;
    const fields = form.elements;
    const filled = [];
    for (const [field, label] of [['title', '品名'], ['spec', '規格'], ['expiry', '效期']]) {
      if (!result[field] || fields[field].value || (field === 'expiry' && previousEdit)) continue;
      fields[field].value = field === 'expiry' ? result[field] : result[field].slice(0, fields[field].maxLength);
      filled.push(label);
    }
    status.textContent = filled.length
      ? '已帶入' + filled.join('、') + '，請核對後再儲存。'
      : '這張照片沒有辨識到可帶入的資料，或欄位已有內容。';
  } catch {
    if (current()) status.textContent = '照片辨識未完成。可以再試一次或手動填寫。';
  } finally {
    control.disabled = false;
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

if (demo) {
  authStatus.textContent = '版面預覽，使用示範庫存。';
  $('#signIn').hidden = true;
} else import('./cloud.js').then(module => {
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
    $('#categoryFilter').value = '';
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
