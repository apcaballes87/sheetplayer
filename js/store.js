// store.js - saves scanned songs on the phone (IndexedDB). A song keeps its page pictures and the AI result.
const DB = 'sheetplayer', ST = 'songs';
let dbp;
function db() {
  dbp = dbp || new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const run = async (mode, fn) => {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(ST, mode);
    const rq = fn(tx.objectStore(ST));
    tx.oncomplete = () => res(rq && rq.result);
    tx.onerror = () => rej(tx.error);
  });
};
export const listSongs = async () => (await run('readonly', (s) => s.getAll())).sort((a, b) => b.updated - a.updated);
export const getSong = (id) => run('readonly', (s) => s.get(id));
export const putSong = (rec) => run('readwrite', (s) => s.put(rec));
export const deleteSong = (id) => run('readwrite', (s) => s.delete(id));
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
