// reader.js - reads sheet music with the Sheet Player music reader (homr, open source) on RunPod.
// The app sends each page to a small forwarder (Supabase function), which holds the RunPod key.
import { prepareImage, blobToBase64 } from './ai.js';
import { musicXmlToPage } from './musicxml.js';

export const READER_URL = 'https://congofivupobtfudnhni.supabase.co/functions/v1/sheetplayer-read';
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('Cancelled'), { name: 'AbortError' })); }, { once: true });
});

async function call(body, signal, fetchFn = fetch) {
  let r;
  try {
    r = await fetchFn(READER_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('No network, or the music reader cannot be reached.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Music reader error ${r.status}`), { status: r.status });
  return j;
}

let lastWarm = 0;
/** Starts a reader worker early (when the Scan screen opens), so the first scan does not wait for it. At most once each 2 minutes. */
export function warmReader(fetchFn = fetch) {
  const now = Date.now();
  if (now - lastWarm < 120000) return false;
  lastWarm = now;
  call({ action: 'warm' }, undefined, fetchFn).catch(() => { lastWarm = 0; });
  return true;
}

/** Reads one picture. Returns the page result (same format as the Gemini reader). */
export async function readPage({ img, title = true, signal, onStage, fetchFn, pollMs = 1000, limitMs = 6 * 60000 }) {
  const image = await blobToBase64(img.blob);
  onStage && onStage('Reading the notes');
  const run = await call({ action: 'run', image, title }, signal, fetchFn);
  const t0 = Date.now();
  let id = run.id, status = run.status;
  try {
    for (;;) {
      if (status === 'COMPLETED') break;
      if (status === 'FAILED' || status === 'CANCELLED' || status === 'TIMED_OUT') throw new Error('The music reader could not read this page.');
      onStage && onStage(status === 'IN_PROGRESS' ? 'The music reader is reading the notes' : 'Starting the music reader');
      if (Date.now() - t0 > limitMs) throw new Error('The music reader took too long. Try again.');
      await sleep(pollMs, signal);
      const s = await call({ action: 'status', id }, signal, fetchFn);
      status = s.status;
      if (status === 'COMPLETED') { run.output = s.output; break; }
      if (s.error && status === 'FAILED') throw new Error('The music reader could not read this page.');
    }
  } catch (e) {
    if (e.name === 'AbortError') call({ action: 'cancel', id }).catch(() => {});
    throw e;
  }
  const out = run.output || {};
  if (out.error) throw new Error(/^No music was found/.test(out.error) ? 'No music was found in this picture.' : out.error);
  if (!out.musicxml) throw new Error('The music reader gave no music.');
  return musicXmlToPage(out.musicxml, { staffs: out.staffs, width: img.width, height: img.height, tempo: out.tempo, lyrics: out.lyrics, systems: out.systems });
}

/** pages: [{blob}] in order. Returns {results, images}, like scanPages() in ai.js. */
export async function readPages({ pages, signal, onStatus }) {
  const results = [], images = [];
  for (let i = 0; i < pages.length; i++) {
    const st = (stage, extra = {}) => onStatus && onStatus({ page: i + 1, total: pages.length, stage, reading: true, ...extra });
    st('Preparing picture');
    const img = await prepareImage(pages[i].blob);
    images.push(img);
    const r = await readPage({ img, title: i === 0, signal, onStage: (s) => st(s) });
    if (!r.measures.length) throw new Error(`No music was found on page ${i + 1}.`);
    st('Done', { measures: r.measures.length });
    results.push(r);
  }
  return { results, images };
}
