import {createHash} from 'node:crypto';
import webpush from 'web-push';
import {validPushEndpoint} from './reminders.js';

const requestTimeout = () => AbortSignal.timeout(8000);
const DAY = 86400000;
const SHORT_RETRY = 300000;
const DEVICE_RETRY = 1800000;
let session;

function toValue(value) {
  if (value == null) return {nullValue: null};
  if (typeof value === 'string') return {stringValue: value};
  if (typeof value === 'number') return {integerValue: String(value)};
  if (Array.isArray(value)) return {arrayValue: {values: value.map(toValue)}};
  throw new Error('Unsupported Firestore value');
}

function fromValue(value) {
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(fromValue);
  if ('mapValue' in value) return fromFields(value.mapValue.fields);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  return undefined;
}

const toFields = data => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, toValue(value)]));
const fromFields = fields => Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, fromValue(value)]));

async function firestoreToken(env, request) {
  if (session?.key === env.FIREBASE_API_KEY && session.until > Date.now()) return session.token;
  const authBase = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
  const response = await request(authBase + '?key=' + encodeURIComponent(env.FIREBASE_API_KEY), {
    method: 'POST', body: JSON.stringify({...JSON.parse(env.FIREBASE_SCHEDULER), returnSecureToken: true}),
    headers: {'Content-Type': 'application/json'}, signal: requestTimeout(), redirect: 'manual'
  });
  if (!response.ok) {
  const error = await response.json().catch(() => null);
  const code = error?.error?.message?.match(/^[A-Z][A-Z0-9_]{2,79}(?=$|\s*:)/)?.[0] || 'UNKNOWN';
  throw new Error('Firebase scheduler authentication failed (' + response.status + '): ' + code);
  }
  const result = await response.json();
  session = {key: env.FIREBASE_API_KEY, token: result.idToken, until: Date.now() + (Number(result.expiresIn) - 60) * 1000};
  return session.token;
}

function firestore(env, token, request) {
  const root = 'https://firestore.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT + '/databases/(default)/documents';
  async function send(path, options = {}, allowed = []) {
    const response = await request(root + path, {
      ...options, headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      signal: requestTimeout(), redirect: 'manual'
    });
    if (allowed.includes(response.status)) return null;
    if (!response.ok) throw new Error('Firestore reminder request failed (' + response.status + ')');
    return response.json();
  }
  const query = (parent, structuredQuery) => send(parent + ':runQuery', {
    method: 'POST', body: JSON.stringify({structuredQuery})
  }).then(rows => rows.flatMap(row => row.document ? [row.document] : []));
  return {send, query};
}

function countReady(data, now) {
  const sent = new Set(data.sent || []);
  const entries = Array.isArray(data.entries) ? data.entries.filter(entry =>
    typeof entry?.key === 'string' && Number.isSafeInteger(entry.at) && !sent.has(entry.key)) : [];
  return {sent, entries, due: entries.filter(entry => entry.at <= now)};
}

function documentPaths(name) {
  const parts = name.split('/');
  if (parts.length !== 9 || parts[5] !== 'chuliyouUsers' || parts[7] !== 'chuliyouPushQueue') return null;
  return {account: '/chuliyouUsers/' + encodeURIComponent(parts[6]), item: encodeURIComponent(parts[8])};
}

async function dispatch(db, job, vapidDetails, now, request) {
  const paths = documentPaths(job.name);
  if (!paths) return;
  const {entries, sent, due} = countReady(fromFields(job.fields), now);
  const current = due.filter(entry => entry.at > now - DAY);
  let retryIn = 0;
  if (current.length) {
    const devices = await db.query(paths.account, {from: [{collectionId: 'devices'}], limit: 5});
    const tag = createHash('sha256').update(job.name + ':' + current.map(entry => entry.key).sort().join('|')).digest('hex');
    const deliveries = await Promise.all(devices.map(async device => {
      const subscription = fromFields(device.fields);
      if (!validPushEndpoint(subscription.endpoint)) return 'invalid-device';
      let details;
      try {
        details = webpush.generateRequestDetails(subscription, JSON.stringify({tag}), {vapidDetails, TTL: 3600});
      } catch { return 'invalid-device'; }
      try {
        const headers = new Headers(details.headers);
        headers.delete('Content-Length');
        const response = await request(details.endpoint, {
          method: 'POST', headers, body: details.body, signal: requestTimeout(), redirect: 'manual'
        });
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
          const id = encodeURIComponent(device.name.split('/').at(-1));
          const precondition = new URLSearchParams({'currentDocument.updateTime': device.updateTime});
          await db.send(paths.account + '/devices/' + id + '?' + precondition, {method: 'DELETE'}, [404, 409, 412]).catch(() => {});
        }
        return response.ok ? 'accepted' : response.status;
      } catch { return 'network-error'; }
    }));
    const accepted = deliveries.filter(result => result === 'accepted').length;
    const transient = deliveries.some(result => result === 'network-error' || result === 408 ||
      result === 429 || (typeof result === 'number' && result >= 500));
    if (transient) retryIn = SHORT_RETRY;
    else if (!accepted) retryIn = DEVICE_RETRY;
    // Log delivery outcomes without user, item, subscription, or credential data.
    console.log('push-delivery', {
      reminders: current.length, devices: devices.length, accepted,
      outcomes: deliveries, retryMinutes: retryIn / 60000
    });
  }
  for (const entry of due) {
    if (!retryIn || entry.at <= now - DAY) sent.add(entry.key);
  }
  const remaining = entries.filter(entry => !sent.has(entry.key));
  const dueAt = remaining.length ? Math.min(...remaining.map(entry => entry.at)) : null;
  const patch = {sent: [...sent], dueAt: retryIn && dueAt !== null && dueAt <= now ? Math.min(now + retryIn, ...remaining.filter(entry => entry.at > now).map(entry => entry.at)) : dueAt};
  await db.send(':commit', {
    method: 'POST',
    body: JSON.stringify({writes: [{
      update: {name: job.name, fields: {entries: job.fields.entries, ...toFields(patch)}},
      currentDocument: {updateTime: job.updateTime}
    }]})
  }, [404, 409, 412]);
}

export async function runScheduled(env, now = Date.now(), request = fetch) {
  const vapidDetails = JSON.parse(env.VAPID_DETAILS);
  webpush.setVapidDetails(vapidDetails.subject, vapidDetails.publicKey, vapidDetails.privateKey);
  const token = await firestoreToken(env, request);
  const db = firestore(env, token, request);
  const configPath = '/chuliyouPublicSettings/push';
  const config = await db.send(configPath, {}, [404]);
  if (fromFields(config?.fields).publicKey !== vapidDetails.publicKey) {
    await db.send(configPath, {method: 'PATCH', body: JSON.stringify({fields: toFields({publicKey: vapidDetails.publicKey})})});
  }

  const condition = (op, timestamp) => ({fieldFilter: {field: {fieldPath: 'dueAt'}, op, value: toValue(timestamp)}});
  const jobs = await db.query('', {
    from: [{collectionId: 'chuliyouPushQueue', allDescendants: true}],
    where: {compositeFilter: {op: 'AND', filters: [
      condition('GREATER_THAN_OR_EQUAL', -8640000000000000), condition('LESS_THAN_OR_EQUAL', now)
    ]}},
    orderBy: [{field: {fieldPath: 'dueAt'}, direction: 'ASCENDING'}], limit: 3
  });
  for (const job of jobs) await dispatch(db, job, vapidDetails, now, request);
}

export default {
  async scheduled(_event, env) {
    await runScheduled(env);
  }
};
