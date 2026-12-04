// ai.js - reads sheet music pictures with Gemini and returns notes, voices and measure boxes.
export const MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite - default, fastest, lowest cost' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash - more accurate, costs more' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon - best accuracy, slowest' },
];
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const MODEL_VERSION = 2; // raise this number to move saved settings to the new default model

export const SYSTEM = `You are an expert in optical music recognition (OMR). You read a picture of printed sheet music and return ONE JSON object. Output JSON only. No text outside the JSON.

The app plays the music, and the user taps a measure on the picture to start there. Be exact about pitch, rhythm, voice and measure position. Never invent notes.

JSON SCHEMA (keep this key order; "measures" must be the LAST key):
{
  "title": string|null,
  "composer": string|null,
  "key": {"fifths": integer -7..7 (sharps positive, flats negative), "mode": "major"|"minor"},
  "time": [numerator, denominator],
  "tempoQuarterBpm": number|null,
  "measures": [
    {
      "box": [ymin, xmin, ymax, xmax],
      "time": [n, d],
      "key": {"fifths": integer, "mode": "major"|"minor"},
      "pickup": true,
      "notes": [ [voice, pitch, start, duration, tie], ... ]
    }
  ]
}

RULES
1. "key" and "time" are the key signature and time signature that apply at the FIRST measure of this picture. If the picture shows none at its start, use the values given in CONTEXT.
2. "tempoQuarterBpm": only if a tempo is printed (for example "Q = 72" or "Andante q=80"). Convert to quarter notes per minute (dotted quarter = 60 means 90). Use null if no tempo is printed.
3. "measures": list EVERY measure in reading order: system 1 left to right, then system 2, and so on. Do not skip any measure. Include a partial measure at the start of a system or page.
4. "box": integers 0..1000, normalized to the whole picture, [ymin, xmin, ymax, xmax]. It covers the full measure: from its left barline to its right barline, and from the top line of the top staff to the bottom line of the bottom staff of that system (all staves of the system). For the first measure of a system, start the box AFTER the clef and key signature if you can see where they end. Boxes of measures in the same system must have the same ymin and ymax and must not overlap.
5. "time" and "key" inside a measure: only when the signature CHANGES at that measure. "pickup": true only for an incomplete first measure of the piece (anacrusis).
6. "notes": one entry per sounding note. Format [voice, pitch, start, duration, tie].
   - voice: "S", "A", "T" or "B". Standard hymn layout: the treble staff has soprano (stems up) and alto (stems down); the bass staff has tenor (stems up) and bass (stems down). With four separate staves, use S, A, T, B from top to bottom. When two note heads share one stem (the usual hymn style), the upper head is the upper voice (S on the treble staff, T on the bass staff) and the lower head is the lower voice (A on the treble staff, B on the bass staff). If one single note head carries two voices (same pitch), output two notes, one for each voice. For a single melody line, a piano part or any other layout, use "S" for the top or main line and "A", "T", "B" for the lower lines, as well as you can.
   - pitch: scientific pitch with octave. "C4" is middle C. Use "#" and "b", for example "F#4", "Bb3". Apply the key signature and any accidental earlier in the same measure (an accidental lasts until the barline for that pitch and octave). Give the real sounding pitch: a treble clef with a small 8 below the clef (tenor line) sounds one octave lower than written.
   - start: where the note begins, counted from the start of its measure, in QUARTER-NOTE units. duration: its length in quarter-note units. Examples: quarter 1, half 2, dotted half 3, whole 4, eighth 0.5, sixteenth 0.25, dotted quarter 1.5, triplet eighth 0.3333. This holds in any time signature (in 6/8 an eighth is 0.5 and a dotted quarter is 1.5).
   - tie: 1 if this note is tied to the next note of the same pitch (also across a barline). Otherwise 0. Do NOT join tied notes yourself.
7. Do not output rests. Keep the start times right so the rests become gaps.
8. Ignore lyrics, chord symbols, dynamics, articulations, fermatas, ornaments and grace notes. Ignore repeat signs, endings and D.C./D.S.: write each printed measure once, in order.
9. CHECK each voice in each measure: its notes plus its rests must fill the measure exactly (numerator x 4 / denominator quarter units). If not, read the measure again and fix it.`;

// Pass 1: find the lines of music (systems) on a page. Pass 2 reads each line alone, from a close-up cut-out.
export const SYSTEMS_PROMPT = `You are an expert in optical music recognition (OMR). You look at a picture of one page of printed sheet music. You find each SYSTEM and return ONE JSON object. Output JSON only. No text outside the JSON.

A system is one line of music: all the staves that are joined by the brace or bracket and the left bar line (for example a treble staff and a bass staff). Pages of hymns usually have 4 to 8 systems.

JSON SCHEMA (keep this key order; "systems" must be the LAST key):
{
  "title": string|null,
  "composer": string|null,
  "tempoQuarterBpm": number|null,
  "systems": [ { "box": [ymin, xmin, ymax, xmax] } ]
}

RULES
1. "systems": one entry for each system, from the top of the page to the bottom. Do not skip any system. Do not add anything that is not a system (titles, text, page numbers).
2. "box": integers 0..1000, normalized to the whole picture. ymin is just above the highest thing of the top staff (the top staff line, high notes, ledger lines). ymax is just below the lowest thing of the bottom staff (the bottom staff line, low notes, ledger lines). xmin is the left end of the staves (the clef and brace are inside). xmax is the right end of the staves. Lyrics between the staves are inside the box. Boxes must not overlap.
3. "tempoQuarterBpm": only if a tempo is printed (for example "Q = 72"). Convert to quarter notes per minute. Use null if none is printed.`;

export const CROP_NOTE = `

NOTE FOR THIS PICTURE: it shows ONE system (one line of music, about 2 to 6 measures), cut out of a page. Treat it as the whole picture. "box" values are normalized to THIS cut-out picture (0..1000). Read the measures one at a time, from left to right. In each measure, read every voice from left to right, count the beats, and give the right length to each note (eighth notes are joined by a beam). Do not copy a measure from another measure.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** How much to scale a picture: make it smaller when it is too big, and bigger (up to 4 times) when it is too small.
 * Small pictures (for example a screenshot) have note heads of only a few pixels. The AI reads them much better after enlarging. */
export function scaleFor(w, h, { maxEdge = 2400, minWidth = 2000, maxUp = 4 } = {}) {
  const down = maxEdge / Math.max(w, h);
  const up = Math.min(maxUp, minWidth / w);
  return Math.min(down, Math.max(1, up));
}

export async function prepareImage(blob, maxEdge = 2400) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const s = scaleFor(bmp.width, bmp.height, { maxEdge });
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close && bmp.close();
  const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  return { blob: out, width: w, height: h };
}

export function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(blob);
  });
}

function friendly(status, msg) {
  if (status === 400 && /api key/i.test(msg)) return 'The API key is not valid. Check it in Settings.';
  if (status === 401 || status === 403) return `Google refused the request (${status}). Check the API key and that the Gemini API is on for its project. ${msg}`;
  if (status === 404) return `This model name is not known: check the model in Settings. ${msg}`;
  if (status === 429) return 'Too many requests or no quota left for this key. Wait a minute and try again, or check billing. ' + msg;
  return `Gemini error ${status}: ${msg}`;
}

// Wait limits. The AI can think for a while before it sends the first word.
export const LIMITS = { firstMs: 180000, gapMs: 60000, totalMs: 420000 };

/** Read one streamed answer (server-sent events). Returns an object like a normal answer. onProgress gets {chars, measures}. */
export async function readStream(res, { onProgress, touch }) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', text = '', finish = '', block = '';
  const eat = (line) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    let j; try { j = JSON.parse(raw); } catch { return; }
    if (j.error) throw new Error(friendly(j.error.code || 500, j.error.message || 'stream error'));
    const c = j.candidates && j.candidates[0];
    if (c && c.content && c.content.parts) for (const p of c.content.parts) if (!p.thought && typeof p.text === 'string') text += p.text;
    if (c && c.finishReason) finish = c.finishReason;
    if (j.promptFeedback && j.promptFeedback.blockReason) block = j.promptFeedback.blockReason;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    touch();
    buf += dec.decode(value, { stream: true });
    let k;
    while ((k = buf.search(/\r?\n/)) >= 0) { eat(buf.slice(0, k)); buf = buf.slice(buf.indexOf('\n', k) + 1); }
    onProgress && onProgress({ chars: text.length, measures: (text.match(/"box"/g) || []).length });
  }
  if (buf) eat(buf);
  const out = { candidates: [{ content: { parts: text ? [{ text }] : [] }, finishReason: finish }] };
  if (block) out.promptFeedback = { blockReason: block };
  return out;
}

export async function callGemini({ apiKey, model, image, text, signal, onRetry, onProgress, memo = { start: 0 }, limits = LIMITS, system = SYSTEM }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const b64 = await blobToBase64(image);
  // Try the best settings first. If the model says a setting is wrong (HTTP 400), try with fewer settings.
  const attempts = [
    { thinkingConfig: { thinkingLevel: 'high' }, mediaResolution: 'MEDIA_RESOLUTION_HIGH' },
    { thinkingConfig: { thinkingLevel: 'high' } },
    {},
  ];
  let lastErr = new Error('No answer');
  for (let ai = memo.start; ai < attempts.length; ai++) {
    const extra = attempts[ai];
    for (let retry = 0; retry < 3; retry++) {
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: b64 } }, { text }] }],
        generationConfig: { responseMimeType: 'application/json', ...extra },
      };
      // One controller stops the request when the user cancels, or when the AI is silent for too long.
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      if (signal) { if (signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' }); signal.addEventListener('abort', onAbort); }
      const t0 = Date.now(); let last = t0, got = false, stalled = '';
      const touch = () => { last = Date.now(); got = true; };
      const watch = setInterval(() => {
        const now = Date.now();
        if (now - t0 > limits.totalMs) stalled = 'The AI took longer than ' + Math.round(limits.totalMs / 60000) + ' minutes.';
        else if (!got && now - last > limits.firstMs) stalled = 'The AI did not start to answer in ' + Math.round(limits.firstMs / 1000) + ' seconds.';
        else if (got && now - last > limits.gapMs) stalled = 'The AI stopped in the middle of the answer.';
        if (stalled) ctl.abort();
      }, 500);
      try {
        let res;
        try {
          res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body), signal: ctl.signal });
        } catch (e) {
          if (stalled) throw new Error(stalled + ' Try again, or use a smaller picture.');
          if (e.name === 'AbortError') throw e;
          throw new Error('No network, or the request was blocked. ' + e.message);
        }
        if (res.ok) {
          try {
            const j = await readStream(res, { onProgress, touch });
            memo.start = ai; // later pages begin with the setting that worked
            return j;
          } catch (e) {
            if (stalled) throw new Error(stalled + ' Try again, or use a smaller picture.');
            if (e.name === 'AbortError') throw e;
            throw new Error('The connection broke while the AI was answering. ' + e.message);
          }
        }
        const raw = await res.text();
        let msg = raw;
        try { const jj = JSON.parse(raw); msg = (Array.isArray(jj) ? jj[0] : jj).error?.message || raw; } catch { /* keep raw */ }
        lastErr = Object.assign(new Error(friendly(res.status, msg)), { status: res.status });
        if (res.status === 400 && /api key/i.test(msg)) throw lastErr;
        if ([429, 500, 503].includes(res.status) && retry < 2) { onRetry && onRetry(res.status); await sleep((res.status === 429 ? 12000 : 3000) * (retry + 1)); continue; }
        break;
      } finally {
        clearInterval(watch);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }
    if (lastErr.status !== 400) throw lastErr;
  }
  throw lastErr;
}

/** Make JSON from the model text. If the answer was cut off, keep all complete measures. */
export function parseModelJson(text) {
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* try repair */ }
  const i = t.lastIndexOf(']}');
  if (i > 0) { try { return JSON.parse(t.slice(0, i + 2) + ']}'); } catch { /* fall through */ } }
  throw new Error('The AI answer was not valid JSON.');
}

function responseText(j) {
  const cand = j.candidates && j.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  if (!text) {
    const why = (cand && cand.finishReason) || (j.promptFeedback && j.promptFeedback.blockReason) || 'no text';
    throw new Error('The AI gave no answer (' + why + ').');
  }
  return text;
}

export function pageFromResponse(j) {
  const obj = parseModelJson(responseText(j));
  if (!obj || !Array.isArray(obj.measures)) throw new Error('The AI answer has no measures.');
  return obj;
}

// ---------- read a page line by line ----------

/** Keep only boxes that can be a system. Sorted from top to bottom. Returns [{box:[ymin,xmin,ymax,xmax]}]. */
export function validSystems(list) {
  const out = [];
  for (const it of Array.isArray(list) ? list : []) {
    const b = it && it.box;
    if (!Array.isArray(b) || b.length !== 4 || b.some((v) => typeof v !== 'number' || !isFinite(v))) continue;
    let [y0, x0, y1, x1] = b.map((v) => Math.max(0, Math.min(1000, v)));
    if (y1 < y0) [y0, y1] = [y1, y0];
    if (x1 < x0) [x0, x1] = [x1, x0];
    if (y1 - y0 < 15 || x1 - x0 < 150) continue;
    out.push({ box: [y0, x0, y1, x1] });
  }
  out.sort((a, b) => a.box[0] - b.box[0]);
  // two boxes on the same line: keep the first
  return out.filter((s, i) => !out.slice(0, i).some((t) => Math.min(s.box[2], t.box[2]) - Math.max(s.box[0], t.box[0]) > 0.5 * Math.min(s.box[2] - s.box[0], t.box[2] - t.box[0])));
}

/** A little room around a system box, so no note is cut. Everything is normalized 0..1000. */
export function padBox([y0, x0, y1, x1], py = 8, px = 10) {
  return [Math.max(0, y0 - py), Math.max(0, x0 - px), Math.min(1000, y1 + py), Math.min(1000, x1 + px)];
}

/** A measure box in the cut-out (0..1000) -> a box on the whole page (0..1000). crop = the cut-out area on the page. */
export function mapBox(local, crop) {
  const [cy0, cx0, cy1, cx1] = crop;
  const my = (v) => cy0 + (v * (cy1 - cy0)) / 1000, mx = (v) => cx0 + (v * (cx1 - cx0)) / 1000;
  return [Math.round(my(local[0])), Math.round(mx(local[1])), Math.round(my(local[2])), Math.round(mx(local[3]))];
}

const sameKey = (a, b) => !!a && !!b && a.fifths === b.fifths && a.mode === b.mode;
const sameTime = (a, b) => Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/**
 * Put the answers for the lines of one page together.
 * parts: [{ crop:[y0,x0,y1,x1], res:{key,time,measures} }] in order. head: {title, composer, tempoQuarterBpm}.
 * ctx: key and time at the end of the page before (or null). allowPickup: true for the first page only.
 */
export function mergeSystems(parts, { head = {}, ctx = null, allowPickup = false } = {}) {
  const first = parts[0].res;
  const key0 = first.key || (ctx && ctx.key) || { fifths: 0, mode: 'major' };
  const time0 = first.time || (ctx && ctx.time) || [4, 4];
  let curKey = key0, curTime = time0;
  const measures = [];
  parts.forEach((p, si) => {
    const list = p.res.measures || [];
    // all measures of one line get the same top and bottom edge
    const y0 = median(list.filter((m) => m.box).map((m) => m.box[0])), y1 = median(list.filter((m) => m.box).map((m) => m.box[2]));
    list.forEach((m, mi) => {
      const o = { ...m };
      if (m.box) { const [a, b, c, d] = mapBox([y0 || m.box[0], m.box[1], y1 || m.box[2], m.box[3]], p.crop); o.box = [a, b, c, d]; }
      if (!(allowPickup && si === 0 && mi === 0)) delete o.pickup;
      // the signature printed at the start of a line: a change from the line before is written on its first measure
      if (mi === 0 && si > 0) {
        if (p.res.key && !sameKey(p.res.key, curKey) && !o.key) o.key = p.res.key;
        if (p.res.time && !sameTime(p.res.time, curTime) && !o.time) o.time = p.res.time;
      }
      if (o.key) curKey = o.key;
      if (o.time) curTime = o.time;
      measures.push(o);
    });
  });
  const pick = (k) => head[k] != null ? head[k] : (parts.map((p) => p.res[k]).find((v) => v != null) ?? null);
  return { title: pick('title'), composer: pick('composer'), key: key0, time: time0, tempoQuarterBpm: pick('tempoQuarterBpm'), measures };
}

async function pool(items, n, fn, signal) {
  const out = new Array(items.length);
  let next = 0, failed = null;
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', onAbort); }
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length || failed) return;
      try { out[i] = await fn(items[i], i, ctl.signal); } catch (e) { if (!failed) { failed = e; ctl.abort(); } return; }
    }
  };
  try { await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker)); } finally { signal && signal.removeEventListener('abort', onAbort); }
  if (failed) throw failed;
  return out;
}

/** Cut a part out of the photo. box = [y0,x0,y1,x1] normalized 0..1000. Returns a JPEG blob. */
async function cropImage(bmp, box, maxEdge = 3000) {
  const sx = Math.round((box[1] / 1000) * bmp.width), sy = Math.round((box[0] / 1000) * bmp.height);
  const sw = Math.max(16, Math.round(((box[3] - box[1]) / 1000) * bmp.width)), sh = Math.max(16, Math.round(((box[2] - box[0]) / 1000) * bmp.height));
  const k = scaleFor(sw, sh, { maxEdge });
  const c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
}

const stopThrough = (e) => e && (e.name === 'AbortError' || [400, 401, 403, 404, 429].includes(e.status));

/** Find the systems of one page. Returns {head, systems} or null when the answer cannot be used. */
async function findSystems({ apiKey, model, img, signal, memo, onRetry }) {
  try {
    const j = await callGemini({ apiKey, model, image: img.blob, text: 'Return the JSON for this page now.', signal, memo, onRetry, system: SYSTEMS_PROMPT });
    const obj = parseModelJson(responseText(j));
    const systems = validSystems(obj && obj.systems);
    if (systems.length < 2) return null;
    return { head: { title: obj.title, composer: obj.composer, tempoQuarterBpm: obj.tempoQuarterBpm }, systems };
  } catch (e) {
    if (stopThrough(e)) throw e;
    return null; // the whole page is read in one piece instead
  }
}

async function readBySystems({ blob, img, found, pageNo, total, ctx, apiKey, model, signal, memo, onStatus, onRetry }) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const n = found.systems.length, counts = new Array(n).fill(0), res = new Array(n);
    let done = 0;
    const report = (stage) => onStatus && onStatus({ page: pageNo, total, stage, reading: true, measures: counts.reduce((a, b) => a + b, 0) });
    const readOne = async (k, c, sig) => {
      const crop = padBox(found.systems[k].box);
      const image = await cropImage(bmp, crop);
      let text = `This is line ${k + 1} of ${n} on page ${pageNo} of ${total}. Return the JSON for this picture now.`;
      if (c) text += ` CONTEXT: the line before ended with key ${JSON.stringify(c.key)} and time signature ${JSON.stringify(c.time)}.`;
      const j = await callGemini({ apiKey, model, image, text, signal: sig, memo, onRetry, system: SYSTEM + CROP_NOTE,
        onProgress: (p) => { counts[k] = p.measures; report(`AI is reading line ${Math.min(n, done + 1)} of ${n}`); } });
      const r = pageFromResponse(j);
      counts[k] = r.measures.length; done++;
      return { crop, res: r };
    };
    report(`AI is reading line 1 of ${n}`);
    res[0] = await readOne(0, ctx, signal); // the first line gives the key and time for the others
    const c0 = lastContext(res[0].res);
    const rest = await pool([...Array(n).keys()].slice(1), 3, (k, _i, sig) => readOne(k, c0, sig), signal);
    rest.forEach((r, i) => { res[i + 1] = r; });
    const parts = res.filter((p) => p.res.measures.length);
    if (!parts.length) return null;
    return mergeSystems(parts, { head: found.head, ctx, allowPickup: pageNo === 1 });
  } finally { bmp.close && bmp.close(); }
}

function lastContext(res) {
  let key = res.key, time = res.time;
  for (const m of res.measures) { if (m.key) key = m.key; if (m.time) time = m.time; }
  return { key, time };
}

/** pages: [{blob}] in order. Returns {results, images}. onStatus gets {page,total,stage}. */
export async function scanPages({ pages, apiKey, model, signal, onStatus, bySystem = true }) {
  if (!apiKey) throw new Error('Add your Gemini API key in Settings first.');
  const results = [], images = [], memo = { start: 0 };
  let ctx = null;
  for (let i = 0; i < pages.length; i++) {
    const st = (stage) => onStatus && onStatus({ page: i + 1, total: pages.length, stage });
    st('Preparing picture');
    const img = await prepareImage(pages[i].blob);
    images.push(img);
    const onRetry = () => st('Server busy, trying again');
    let r = null;
    if (bySystem) {
      onStatus && onStatus({ page: i + 1, total: pages.length, stage: 'AI is looking for the lines of music', reading: true, measures: 0 });
      const found = await findSystems({ apiKey, model, img, signal, memo, onRetry });
      if (found) r = await readBySystems({ blob: pages[i].blob, img, found, pageNo: i + 1, total: pages.length, ctx, apiKey, model, signal, memo, onStatus, onRetry });
    }
    if (!r) { // one request for the whole page
      onStatus && onStatus({ page: i + 1, total: pages.length, stage: 'AI is looking at the music', reading: true, measures: 0 });
      let text = `This is page ${i + 1} of ${pages.length}. Return the JSON for this picture now.`;
      if (ctx) text += ` CONTEXT: the previous page ended with key ${JSON.stringify(ctx.key)} and time signature ${JSON.stringify(ctx.time)}.`;
      const j = await callGemini({ apiKey, model, image: img.blob, text, signal, memo, onRetry, onProgress: (p) => onStatus && onStatus({ page: i + 1, total: pages.length, stage: 'AI is writing the notes', measures: p.measures, reading: true }) });
      r = pageFromResponse(j);
    }
    if (!r.measures.length) throw new Error(`The AI found no music on page ${i + 1}.`);
    results.push(r);
    ctx = lastContext(r);
  }
  return { results, images };
}
