// share.js - turns a song into a short piece of text (to send in a message) and back. No photo is sent, only the notes.
import { buildSong } from './score.js';

const MAX_JSON = 3 * 1024 * 1024; // the biggest song we accept after unzipping

/** Keeps only what the player needs: notes and words. Boxes (places on the photo) are dropped. */
export function slim(results) {
  return (results || []).filter(Boolean).map((r) => {
    const o = {};
    for (const k of ['title', 'composer', 'key', 'time', 'tempoQuarterBpm']) if (r[k] != null) o[k] = r[k];
    o.measures = (r.measures || []).map((m) => {
      const x = { notes: (m.notes || []).filter(Array.isArray).map((n) => n.slice(0, 5)) };
      if (m.pickup) x.pickup = 1;
      if (m.len) x.len = m.len;
      if (m.nl) x.nl = 1;
      if (m.time) x.time = m.time;
      if (m.key) x.key = m.key;
      if (Array.isArray(m.lyrics) && m.lyrics.length) x.lyrics = m.lyrics.filter(Array.isArray).map((l) => l.slice(0, 4)); // words without places on the photo
      return x;
    });
    return o;
  });
}

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = (t) => { const s = atob(t.replace(/-/g, '+').replace(/_/g, '/')); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

async function pipe(bytes, stream, cap = Infinity) {
  const rd = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.length;
    if (n > cap) { rd.cancel().catch(() => {}); throw new Error('This song is too big.'); }
    parts.push(value);
  }
  const out = new Uint8Array(n); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Gives the text code of a song. The first letter says how it is packed: 1 = zipped, 0 = plain. */
export async function encodeSong(name, results) {
  const raw = new TextEncoder().encode(JSON.stringify({ v: 1, n: String(name || '').slice(0, 120), r: slim(results) }));
  if (typeof CompressionStream !== 'undefined') {
    try { return '1' + b64(await pipe(raw, new CompressionStream('deflate-raw'))); } catch { /* use plain */ }
  }
  return '0' + b64(raw);
}

/** Reads a code. Gives { name, results } or throws an Error with a message for the person. */
export async function decodeSong(code) {
  const c = String(code || '').trim();
  if (!/^[01][A-Za-z0-9_-]+$/.test(c)) throw new Error('This is not a Sheet Player song link.');
  let bytes;
  try { bytes = unb64(c.slice(1)); } catch { throw new Error('This song link is damaged. Ask for the link again.'); }
  if (c[0] === '1') {
    if (typeof DecompressionStream === 'undefined') throw new Error('This phone is too old to open this song. Update the phone.');
    try { bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_JSON); } catch (e) { throw new Error(e.message === 'This song is too big.' ? e.message : 'This song link is damaged. Ask for the link again.'); }
  } else if (bytes.length > MAX_JSON) throw new Error('This song is too big.');
  let data;
  try { data = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('This song link is damaged. Ask for the link again.'); }
  if (!data || data.v !== 1 || !Array.isArray(data.r) || !data.r.length || data.r.length > 40) throw new Error('This song link is from a newer version of the app. Update the app.');
  const results = slim(data.r);
  const song = buildSong(results, { noBox: true });
  if (!song.events.length) throw new Error('This song has no notes.');
  return { name: String(data.n || song.title || 'Shared song').slice(0, 120), results };
}

/** Finds the code in a pasted link or message. */
export function codeFromText(text) {
  const m = /#s=([01][A-Za-z0-9_-]+)/.exec(String(text || ''));
  if (m) return m[1];
  const t = String(text || '').trim();
  return /^[01][A-Za-z0-9_-]{20,}$/.test(t) ? t : null;
}

/** A short stable id for a code, so the same song is not added twice. */
export function idFor(code) {
  let h1 = 0x811c9dc5, h2 = 0x1b873593;
  for (let i = 0; i < code.length; i++) { const c = code.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 + c, 2246822519) >>> 0; }
  return 'sh-' + h1.toString(36) + h2.toString(36);
}
