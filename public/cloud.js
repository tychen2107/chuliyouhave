import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendPasswordResetEmail, signInWithPopup, GoogleAuthProvider, signOut} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore, doc, collection, onSnapshot, runTransaction, getDocFromServer,
  setDoc, deleteDoc} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import {barcodeKey, itemLocation, pushQueue} from './model.js';

const app = initializeApp({
  apiKey: 'AIzaSyDykrZdOx274KM_JyPA5mJ2OFRUrHU7w7o',
  authDomain: 'chuliyouhave-6f100.firebaseapp.com',
  projectId: 'chuliyouhave-6f100',
  storageBucket: 'chuliyouhave-6f100.firebasestorage.app',
  messagingSenderId: '58736619156',
  appId: '1:58736619156:web:a401e6663d085f3e8b4e81'
});
const auth = getAuth(app);
const db = getFirestore(app);
const root = uid => doc(db, 'chuliyouUsers', uid);
const itemPath = (uid, id) => doc(root(uid), 'chuliyouItems', id);
const codePath = (uid, code) => doc(root(uid), 'codes', code);
export const watchAuth = callback => onAuthStateChanged(auth, callback);
export const watchItems = (uid, callback, error) => onSnapshot(collection(root(uid), 'chuliyouItems'),
  {includeMetadataChanges: true}, snap => callback(snap.docs.map(d => d.data()), !snap.metadata.fromCache), error);
export const login = (email, pass) => signInWithEmailAndPassword(auth, email, pass);
export const register = (email, pass) => createUserWithEmailAndPassword(auth, email, pass);
export const reset = email => sendPasswordResetEmail(auth, email);
export const google = () => signInWithPopup(auth, new GoogleAuthProvider());
export const logout = () => signOut(auth);

export function mutate(uid, id, transform, importing = false) {
  return runTransaction(db, async tx => {
    const ref = itemPath(uid, id);
    const snap = await tx.get(ref);
    const before = snap.data();
    const queue = doc(root(uid), 'chuliyouPushQueue', id);
    const queueSnap = await tx.get(queue);
    if (importing && before) return false;
    const after = transform(before);
    const oldCode = barcodeKey(before?.code || "");
    const newCode = barcodeKey(after?.code || "");
    if (newCode && newCode !== oldCode) {
      const occupied = await tx.get(codePath(uid, newCode));
      if (occupied.exists() && occupied.data().id !== id) {
        if (importing) return false;
        throw new Error('這個條碼已經登錄。');
      }
    }
    if (oldCode && oldCode !== newCode) tx.delete(codePath(uid, oldCode));
    if (newCode && oldCode !== newCode) tx.set(codePath(uid, newCode), {id});
    if (after) {
      if (new TextEncoder().encode(JSON.stringify(after)).length > 850000) throw new Error('這筆備品的資料量超過上限，請縮小照片或拆分批次。');
      const {nextPushAt, ...item} = after;
      tx.set(ref, item);
      tx.set(queue, pushQueue(item, queueSnap.data()));
    } else {
      tx.delete(ref);
      tx.delete(queue);
    }
    return true;
  });
}

export function renameLocations(uid, ids, oldKey, nextName) {
  return runTransaction(db, async tx => {
    const refs = [...new Set(ids)].map(id => itemPath(uid, id));
    const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
    for (const snapshot of snapshots) {
      const current = itemLocation(snapshot.data()?.location).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
      if (snapshot.exists() && current === oldKey && snapshot.data().location !== nextName) {
        tx.update(snapshot.ref, {location:nextName});
      }
    }
  });
}

export function assignLocations(uid, changes, destination) {
  return runTransaction(db, async tx => {
    if (!changes.length || changes.length > 450 || !itemLocation(destination)) throw new Error('請選擇有效的地點與備品。');
    const snapshots = await Promise.all(changes.map(change=>tx.get(itemPath(uid,change.id))));
    if (!snapshots.every((snapshot,index)=>snapshot.exists() &&
      itemLocation(snapshot.data().location) === changes[index].previous))
      throw new Error('有備品已被移動或移除，沒有套用任何變更，請關閉後重新選擇。');
    for (const snapshot of snapshots) tx.update(snapshot.ref,{location:destination});
  });
}

const settings = doc(db, 'chuliyouPublicSettings', 'push');
const devicePath = (uid, id) => doc(root(uid), 'devices', id);
export async function pushKey() {
  const result = await getDocFromServer(settings);
  if (!result.exists()) throw new Error('推播後端尚未啟用。');
  return result.data().publicKey;
}
export const readDevice = async (uid, id) => (await getDocFromServer(devicePath(uid, id))).data();
export const addDevice = (uid, id, subscription) => setDoc(devicePath(uid, id), subscription);
export const removeDevice = (uid, id) => deleteDoc(devicePath(uid, id));

export async function migrateQueue(uid, id) {
  return runTransaction(db, async tx => {
    const queue = doc(root(uid), 'chuliyouPushQueue', id);
    if ((await tx.get(queue)).exists()) return;
    const item = (await tx.get(itemPath(uid, id))).data();
    if (item) tx.set(queue, pushQueue(item));
  });
}
