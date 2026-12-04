// score.js - turns AI page results into one song timeline. Pure code, no browser needed.
export const VOICES = ['S', 'A', 'T', 'B'];
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJ = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MIN = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
const GRID = 48; // beat grid used to match tied notes

export function pitchToMidi(p) {
  const m = /^([A-Ga-g])([#b♯♭x]{0,2})(-?\d)$/.exec(String(p).trim());
  if (!m) return null;
  let n = STEP[m[1].toUpperCase()];
  for (const ch of m[2]) {
    if (ch === '#' || ch === '♯') n += 1;
    else if (ch === 'b' || ch === '♭') n -= 1;
    else if (ch === 'x') n += 2;
  }
  return n + (parseInt(m[3], 10) + 1) * 12;
}

export function midiToName(m) {
  return SHARP_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
}

export function tonicPc(fifths, mode) {
  const maj = (((fifths * 7) % 12) + 12) % 12;
  return mode === 'minor' ? (maj + 9) % 12 : maj;
}

export function keyName(fifths, mode, semis = 0) {
  const pc = (((tonicPc(fifths, mode) + semis) % 12) + 12) % 12;
  return mode === 'minor' ? MIN[pc] + ' minor' : MAJ[pc] + ' major';
}

export const tsLen = (ts) => (ts[0] * 4) / ts[1];
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

function cleanBox(b) {
  if (!Array.isArray(b) || b.length !== 4) return null;
  let [y0, x0, y1, x1] = b.map(Number);
  if (![y0, x0, y1, x1].every(Number.isFinite)) return null;
  y0 = Math.max(0, Math.min(1000, y0)); y1 = Math.max(0, Math.min(1000, y1));
  x0 = Math.max(0, Math.min(1000, x0)); x1 = Math.max(0, Math.min(1000, x1));
  if (y1 - y0 < 2 || x1 - x0 < 2) return null;
  return [y0, x0, y1, x1];
}

function cleanKey(k) {
  if (!k || !Number.isInteger(k.fifths) || k.fifths < -7 || k.fifths > 7) return null;
  return { fifths: k.fifths, mode: k.mode === 'minor' ? 'minor' : 'major' };
}

function cleanTs(t) {
  if (!Array.isArray(t) || t.length !== 2) return null;
  const [n, d] = t.map(Number);
  if (!(n >= 1 && n <= 32) || ![1, 2, 4, 8, 16, 32].includes(d)) return null;
  return [n, d];
}

/** pages: array of page results (see ai.js). Returns the song used by the player and the screen. */
export function buildSong(pages, opts = {}) {
  let ts = [4, 4];
  let key = { fifths: 0, mode: 'major' };
  let firstKey = null;
  let title = null, composer = null, tempo = null;
  const measures = [];
  let beat = 0;
  const lyrics = [];
  // first pass: the notes of each measure, and what the reader says about its length and line
  const raw = [];
  pages.forEach((pg, pi) => {
    if (!pg) return; // a page that is not read yet (or could not be read) keeps its place, so page numbers stay right
    title = title || pg.title || null;
    composer = composer || pg.composer || null;
    if (tempo == null && num(pg.tempoQuarterBpm) && pg.tempoQuarterBpm > 20 && pg.tempoQuarterBpm < 300) tempo = pg.tempoQuarterBpm;
    ts = cleanTs(pg.time) || ts;
    key = cleanKey(pg.key) || key;
    if (!firstKey) firstKey = { ...key };
    (pg.measures || []).forEach((m, k) => {
      ts = cleanTs(m.time) || ts;
      key = cleanKey(m.key) || key;
      const notes = [];
      let maxEnd = 0;
      for (const n of m.notes || []) {
        if (!Array.isArray(n)) continue;
        const [v, p, s, d, t] = n;
        const midi = pitchToMidi(p);
        const start = num(s), dur = num(d);
        if (!VOICES.includes(v) || midi == null || start == null || dur == null || dur <= 0 || start < 0) continue;
        notes.push({ v, midi, pitch: String(p).trim(), start, dur: Math.max(dur, 0.05), d0: Math.max(dur, 0.05), tie: t ? 1 : 0 });
        maxEnd = Math.max(maxEnd, start + dur);
      }
      const base = tsLen(ts);
      // len: the length the reader counted (notes and printed rests). Only the music reader gives it, and only when it is short.
      const said = num(m.len) != null && m.len > 0 && m.len < base - 0.02 ? m.len : null;
      raw.push({ m, pi, ts: [...ts], key: { ...key }, notes, maxEnd, base, said, lineStart: !!m.nl || (k === 0 && pi > 0) });
    });
  });
  // second pass: a measure that is split in two parts (for example 3 beats + 1 beat) keeps its real length, so the player adds
  // no silence and the sheet adds no rests. The split can be at the end of a line of music, or inside a line: hymns often
  // have a short measure at a fermata or a repeat sign, and the next short measure starts the next phrase.
  // A short last measure keeps its length too.
  raw.forEach((r, i) => {
    r.pickup = i === 0 && !!r.m.pickup;
    const nx = raw[i + 1];
    if (!r.pickup && !r.partial && nx && r.said != null && nx.said != null && r.ts[0] === nx.ts[0] && r.ts[1] === nx.ts[1] && Math.abs(r.said + nx.said - r.base) < 0.02) {
      r.partial = true; nx.partial = true; nx.cont = true;
      if (!nx.lineStart) nx.keepBar = true; // the barline between the two parts is printed inside the line: keep it on the clean sheet
    }
  });
  const last = raw[raw.length - 1];
  if (last && last.said != null && !last.pickup) last.partial = true;
  for (const r of raw) {
    const { m, pi, ts: mts, key: mkey, notes, maxEnd, base } = r;
    const pickup = r.pickup && measures.length === 0;
    const len = pickup ? Math.max(maxEnd, 0.25) : r.partial ? Math.max(r.said, maxEnd, 0.25) : base;
    const warn = [];
    if (!pickup && maxEnd > len + 0.02) warn.push('too long');
    if (!notes.length) warn.push('no notes');
    const box = cleanBox(m.box);
    if (!box && !opts.noBox) warn.push('no box'); // a song sent as a link has no photo, so no boxes
    for (const l of Array.isArray(m.lyrics) ? m.lyrics : []) {
      if (!Array.isArray(l)) continue;
      const [verse, start, text, kind, lb] = l;
      if (!Number.isInteger(verse) || verse < 0 || verse > 12 || num(start) == null || start < 0 || start >= len + 1e-6 || typeof text !== 'string' || !text.trim()) continue;
      lyrics.push({ verse, abs: beat + start, text: text.trim().slice(0, 40), kind: ['b', 'm', 'e', 's'].includes(kind) ? kind : 's', m: measures.length, page: pi, box: cleanBox(lb) });
    }
    measures.push({
      index: measures.length, page: pi, box, startBeat: beat, len, ts: mts, key: mkey, warn,
      partial: !!r.partial, cont: !!r.cont, ...(r.keepBar ? { keepBar: true } : {}),
      notes: notes.map((n) => ({ ...n, abs: beat + n.start })),
    });
    beat += len;
  }
  // join tied notes (also over the barline)
  const all = measures.flatMap((m) => m.notes.map((n) => Object.assign(n, { m: m.index })));
  const byKey = new Map();
  for (const n of all) byKey.set(`${n.v}|${n.midi}|${Math.round(n.abs * GRID)}`, n);
  for (const n of all) {
    if (!n.tie || n.skip) continue;
    for (let guard = 0; guard < 16; guard++) {
      const next = byKey.get(`${n.v}|${n.midi}|${Math.round((n.abs + n.dur) * GRID)}`);
      if (!next || next.skip || next === n) break;
      n.dur += next.dur;
      next.skip = true;
      if (!next.tie) break;
    }
  }
  const events = all.filter((n) => !n.skip).sort((a, b) => a.abs - b.abs || b.midi - a.midi);
  const lastEnd = events.reduce((mx, n) => Math.max(mx, n.abs + n.dur), beat);
  // A page with one line of words while other pages have more: its words are for every verse (a refrain).
  const verses = Math.max(0, ...lyrics.map((l) => l.verse));
  if (verses > 1) for (let p = 0; p < pages.length; p++) { const own = lyrics.filter((l) => l.page === p); if (own.length && Math.max(...own.map((l) => l.verse)) === 1) own.forEach((l) => (l.verse = 0)); }
  lyrics.sort((a, b) => a.abs - b.abs || a.verse - b.verse);
  return {
    title, composer, key: firstKey || key, tempo, measures, events, totalBeats: beat, endBeat: lastEnd,
    lyrics, verses: lyrics.length ? Math.max(1, verses) : 0,
    warnings: measures.filter((m) => m.warn.length).map((m) => ({ measure: m.index + 1, page: m.page + 1, what: m.warn.join(', ') })),
  };
}

/** The beat of one measure in quarter notes: 1 in 4/4, 2 in 2/2, and 1.5 (a dotted quarter) in 6/8, 9/8, 12/8. */
export function beatUnit(ts) {
  const [n, d] = ts;
  return d === 8 && n > 3 && n % 3 === 0 ? 1.5 : 4 / d;
}

/** The metronome clicks of a song: [{abs, accent}], in time order. Beat 1 of each measure has the accent.
 *  A pickup measure counts back from its bar line, so a one-beat pickup in 4/4 clicks on beat 4. */
export function metronomeClicks(song) {
  const out = [];
  for (const m of song.measures) {
    const unit = beatUnit(m.ts);
    if (m.index === 0 && m.len < tsLen(m.ts) - 0.01) {
      for (let b = m.len - unit; b > -1e-6; b -= unit) out.push({ abs: m.startBeat + b, accent: false });
    } else if (m.cont) {
      // the second part of a measure split over two lines: the count goes on from the first part
      const before = song.measures[m.index - 1].len;
      const first = Math.ceil((before - 1e-6) / unit) * unit - before;
      for (let b = first; b < m.len - 1e-6; b += unit) out.push({ abs: m.startBeat + b, accent: false });
    } else {
      for (let b = 0; b < m.len - 1e-6; b += unit) out.push({ abs: m.startBeat + b, accent: b === 0 });
    }
  }
  return out.sort((a, b) => a.abs - b.abs);
}

/** The words of one verse in time order: [{verse, abs, end, text, kind, m, box, i}]. i = place in song.lyrics. Refrain words (verse 0) are in every verse. */
export function verseLine(song, verse) {
  const list = (song.lyrics || []).map((l, i) => ({ ...l, i })).filter((l) => l.verse === verse || l.verse === 0);
  list.forEach((l, k) => { l.end = k + 1 < list.length ? list[k + 1].abs : song.endBeat; });
  return list;
}

/** The place in a verse line that is sung at a beat (-1 before the first word). */
export function lyricAt(line, beat) {
  let lo = 0, hi = line.length - 1, at = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (line[mid].abs <= beat + 1e-6) { at = mid; lo = mid + 1; } else hi = mid - 1; }
  return at;
}

/** Where the verses start: the measure of the first word, so a played introduction is not repeated for verse 2. */
export function versesStartBeat(song) {
  const first = (song.lyrics || [])[0];
  return first ? song.measures[first.m].startBeat : 0;
}

/** A word: the syllables joined, for the karaoke line. */
export function lyricText(line) {
  let out = '';
  for (const l of line) out += l.text + (l.kind === 'b' || l.kind === 'm' ? '' : ' ');
  return out.trim();
}

export function measureAtBeat(song, beat) {
  const ms = song.measures;
  if (!ms.length) return -1;
  let lo = 0, hi = ms.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ms[mid].startBeat <= beat + 1e-6) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** nx, ny are 0..1000 on the page picture. Returns a measure index or -1. */
export function hitTest(song, page, nx, ny, maxDist = 140) {
  let best = -1, bestD = Infinity;
  for (const m of song.measures) {
    if (m.page !== page || !m.box) continue;
    const [y0, x0, y1, x1] = m.box;
    const dx = nx < x0 ? x0 - nx : nx > x1 ? nx - x1 : 0;
    const dy = ny < y0 ? y0 - ny : ny > y1 ? ny - y1 : 0;
    const d = Math.hypot(dx, dy) + Math.hypot((x0 + x1) / 2 - nx, (y0 + y1) / 2 - ny) * 0.001;
    if (d < bestD) { bestD = d; best = m.index; }
  }
  return bestD <= maxDist ? best : -1;
}
