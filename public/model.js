export function dateString(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function offsetDate(day, count, unit = 'days') {
  const [year, month, date] = day.split('-').map(Number);
  const result = new Date(year, month - 1, date, 12);
  if (unit === 'months') {
    result.setDate(1);
    result.setMonth(result.getMonth() + count);
    result.setDate(Math.min(date, new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate()));
  } else {
    result.setDate(result.getDate() + count);
  }
  return dateString(result);
}

export const instant = local => new Date(local).toISOString();
export function localInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return dateString(date) + 'T' + date.toTimeString().slice(0, 5);
}

export function nextDate(replacement) {
  return instant(offsetDate(replacement.start, replacement.interval, replacement.unit) + 'T' + replacement.time);
}

// The optional original due time is stable even when the next push is snoozed.
export function replacementDueAt(replacement) {
  if (!replacement) return Infinity;
  const stored = Date.parse(replacement.dueAt);
  if (Number.isFinite(stored)) return stored;
  const next = Date.parse(replacement.next);
  if (!Number.isFinite(next)) return Infinity;
  // Older versions stored the snoozed time in next; recover the original cycle when possible.
  try { return Math.min(next, Date.parse(nextDate(replacement))) || next; }
  catch { return next; }
}

export function pushEntries(item) {
  const entries = [];
  for (const batch of item.batches) {
    if (batch.quantity <= 0) continue;
    for (const r of batch.reminders) {
      if (!r.done && !r.sent) entries.push({key: batch.id + '/' + r.id + ':' + Date.parse(r.at), at: Date.parse(r.at)});
    }
  }
  const replacement = item.replacement;
  if (replacement && !replacement.sent) {
    const at = Date.parse(replacement.next);
    entries.push({key: 'replacement:' + at, at});
  }
  return entries;
}

export function pushQueue(item, before) {
  const entries = pushEntries(item);
  const previous = new Set(before?.sent || []);
  const sent = entries.filter(entry => previous.has(entry.key)).map(entry => entry.key);
  const pending = entries.filter(entry => !previous.has(entry.key));
  return {entries, sent, dueAt: !item.stockOnly && pending.length ? Math.min(...pending.map(entry => entry.at)) : null};
}

export const barcodeKey = value => /^0\d{12}$/.test(value) ? value.slice(1) : value;

export const categories = ['生活用品', '保養品', '清潔用品', '個人衛生', '食品飲料', '保健品', '常溫食品', '冷藏／冷凍食品', '其他'];

export function itemCategory(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length <= 24 && !['未分類', '全部分類'].includes(name) ? name : '';
}

export function recognizedFields(items) {
  const lines = items.filter(({score}) => score >= 0.75)
    .map(({text}) => text.normalize('NFKC').replace(/规/g, '規').replace(/数/g, '數').trim());
  const named = lines.map(line => line.match(/^(?:品名|商品名稱|產品名稱)\s*:\s*(.+)/)?.[1]
    ?.split(/\s*(?:用途|規格)\s*:/)[0].trim()).find(Boolean);
  const simpleNames = lines.filter(line => /^[\p{Script=Han}]{4,20}$/u.test(line));
  const title = named || (simpleNames.length === 1 ? simpleNames[0] : '');
  const spec = lines.map(line => line.match(/^(?:規格|容量|淨重|內容量|抽數)\s*:\s*(.+)/)?.[1]).find(Boolean) || '';
  const expiryDates = new Set();
  for (const line of lines) {
    const match = line.match(/(?:^|\s)(?:EXP(?:IRY(?:\s*DATE)?)?|有效日期|有效期限|到期日|賞味期限)\s*:?\s*(20\d{2})[\s./年-]?(\d{2})[\s./月-]?(\d{2})(?!\d)/i);
    if (!match) continue;
    const day = match.slice(1).join('-');
    const parsed = new Date(day + 'T00:00:00Z');
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day) expiryDates.add(day);
  }
  return {title, spec, expiry: expiryDates.size === 1 ? [...expiryDates][0] : ''};
}

// Missing or blank locations stay optional, including in older backups.
export const itemLocation = value => typeof value === 'string' ? value.trim().slice(0, 80) : '';

export function parseBackup(data) {
  const isText = value => typeof value === 'string';
  const validId = value => isText(value) && /^[a-f0-9-]{36}$/.test(value);
  const validInstant = value => isText(value) && Number.isFinite(Date.parse(value));
  const validDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && validInstant(value) && new Date(value).toISOString().slice(0, 10) === value;
  if (![1, 2].includes(data?.version) || !Array.isArray(data.items)) throw new Error('備份格式不符。');
  const ids = new Set();
  const codes = new Set();
  return data.items.map(item => {
    if (!item || !validId(item.id) || ids.has(item.id) || ![item.title, item.spec, item.code, item.photo].every(isText) ||
        !item.title.trim() || item.title.length > 120 || item.spec.length > 500 ||
        (item.code && (!/^\d{8,14}$/.test(item.code) || codes.has(barcodeKey(item.code)))) ||
        (item.photo && !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(item.photo)) || !Array.isArray(item.batches)) throw new Error('備品資料格式不符。');
    ids.add(item.id);
    if (item.code) codes.add(barcodeKey(item.code));
    const batchIds = new Set();
    const batches = item.batches.map(batch => {
      if (!batch || !validId(batch.id) || batchIds.has(batch.id) || !Number.isSafeInteger(batch.quantity) || batch.quantity < 0 ||
          (batch.expiry !== '' && !validDay(batch.expiry))) throw new Error('批次資料格式不符。');
      batchIds.add(batch.id);
      const reminders = data.version === 1 ? (batch.alert ? [{id: batch.id, at: batch.alert}] : []) : batch.reminders;
      if (!Array.isArray(reminders) || reminders.some(r => !r || !validId(r.id) || !validInstant(r.at)) ||
          new Set(reminders.map(r => r.id)).size !== reminders.length) throw new Error('提醒資料格式不符。');
      return {id: batch.id, quantity: batch.quantity, expiry: batch.expiry,
        reminders: reminders.map(r => ({id: r.id, at: instant(r.at), done: r.done === true, sent: r.sent === true}))};
    });
    let replacement = null;
    if (item.replacement != null) {
      const {start, next, interval, unit, time, sent} = item.replacement;
      if (!validDay(start) || !validInstant(next) || !Number.isSafeInteger(interval) || interval < 1 || interval > 3650 ||
          !['days', 'months'].includes(unit) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('更換提醒格式不符。');
      replacement = {start, next: instant(next), interval, unit, time, sent: sent === true};
      if (validInstant(item.replacement.dueAt)) replacement.dueAt = instant(item.replacement.dueAt);
    }
    const location = itemLocation(item.location);
    return {id: item.id, title: item.title, spec: item.spec, code: item.code, photo: item.photo, ...(location ? {location} : {}), category: itemCategory(item.category), stockOnly: item.stockOnly === true, icon: typeof item.icon === 'string' ? item.icon.slice(0, 24) : '', categoryTone: tones.includes(item.categoryTone) ? item.categoryTone : '', refillAt: Number.isInteger(item.refillAt) && item.refillAt >= 0 && item.refillAt <= 99999 ? item.refillAt : null, batches, replacement};
  });
}

export const tones = ['鼠尾草綠', '淡粉', '淡紫', '霧藍', '奶杏', '米白'];
