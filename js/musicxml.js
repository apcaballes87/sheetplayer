// musicxml.js - turns MusicXML from the music reader (homr) into the app's page format (the same format the Gemini reader gives).
// Page format: { title, composer, key:{fifths,mode}, time:[n,d], tempoQuarterBpm, measures:[{ box?, time?, key?, pickup?, len?, nl?, notes:[[voice, pitch, start, dur, tie]], lyrics?:[[verse, start, text, kind, box?]] }] }
// Pure code: it runs in the browser and in Node tests.

// ---------- a small XML reader (enough for MusicXML; keeps comments, because homr writes note positions in them) ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unent = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m));

export function parseXml(text) {
  const root = { tag: '#root', attrs: {}, kids: [] };
  const stack = [root];
  const re = /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) top.kids.push({ tag: '#comment', text: m[1] });
    else if (m[2] != null) top.kids.push({ tag: '#text', text: m[2] });
    else if (m[4]) { if (stack.length > 1) stack.pop(); }
    else if (m[5]) {
      const el = { tag: m[5], attrs: {}, kids: [] };
      m[6].replace(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (_, k, __, a, b) => { el.attrs[k] = unent(a ?? b); return ''; });
      top.kids.push(el);
      if (!m[7]) stack.push(el);
    } else if (m[8] != null && m[8].trim()) top.kids.push({ tag: '#text', text: unent(m[8]) });
  }
  return root;
}
const kids = (el, tag) => (el ? el.kids.filter((k) => k.tag === tag) : []);
const kid = (el, tag) => (el ? el.kids.find((k) => k.tag === tag) : undefined);
const text = (el) => (el ? el.kids.filter((k) => k.tag === '#text').map((k) => k.text).join('').trim() : '');
const kt = (el, tag) => text(kid(el, tag));
const find = (el, tag) => { if (!el) return null; for (const k of el.kids || []) { if (k.tag === tag) return k; const f = find(k, tag); if (f) return f; } return null; };

// ---------- notes ----------
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC = { '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' };
const round = (x) => Math.round(x * 10000) / 10000;

/** Reads all notes of one part. Returns measures with raw notes (staff, xml voice, chord flag, position). */
function readPart(part) {
  let div = 1, staves = 1;
  let key = null, time = null, tempo = null;
  const clefs = {}; // staff number -> 'G' | 'F' | 'C
  const out = [];
  for (const meas of kids(part, 'measure')) {
    let cur = 0, maxPos = 0, lastStart = 0;
    const m = { notes: [], rests: [], key: null, time: null, newSystem: false, len: 0 };
    const items = []; // every note and rest in reading order, for retime()
    for (const el of meas.kids) {
      if (el.tag === 'print' && el.attrs['new-system'] === 'yes') m.newSystem = true;
      else if (el.tag === 'attributes') {
        const d = Number(kt(el, 'divisions')); if (d > 0) div = d;
        const s = Number(kt(el, 'staves')); if (s > 0) staves = s;
        const k = kid(el, 'key');
        if (k && kt(k, 'fifths') !== '') { const f = Number(kt(k, 'fifths')); const nk = { fifths: Math.max(-7, Math.min(7, f)), mode: kt(k, 'mode') === 'minor' ? 'minor' : 'major' }; if (!key || nk.fifths !== key.fifths || nk.mode !== key.mode) m.key = nk; key = nk; }
        for (const c of kids(el, 'clef')) { const sign = kt(c, 'sign'); if (sign) clefs[Number(c.attrs.number) || 1] = sign; }
        const t = kid(el, 'time');
        if (t && kt(t, 'beats')) { const nt = [Number(kt(t, 'beats').split('+').reduce((a, b) => a + Number(b), 0)), Number(kt(t, 'beat-type'))]; if (nt[0] > 0 && nt[1] > 0) { if (!time || nt[0] !== time[0] || nt[1] !== time[1]) m.time = nt; time = nt; } }
      } else if (el.tag === 'backup') { cur = Math.max(0, cur - Number(kt(el, 'duration') || 0)); }
      else if (el.tag === 'forward') { cur += Number(kt(el, 'duration') || 0); maxPos = Math.max(maxPos, cur); }
      else if (el.tag === 'direction') {
        const snd = find(el, 'sound'); const bpm = snd && Number(snd.attrs.tempo);
        if (tempo == null && bpm > 20 && bpm < 300) tempo = bpm;
        const pm = find(el, 'per-minute'); const unit = find(el, 'beat-unit');
        if (tempo == null && pm && Number(text(pm)) > 0) { const q = { whole: 4, half: 2, quarter: 1, eighth: 0.5 }[text(unit)] || 1; tempo = Number(text(pm)) * q * (find(el, 'beat-unit-dot') ? 1.5 : 1); }
      } else if (el.tag === 'sound' && tempo == null && Number(el.attrs.tempo) > 20) tempo = Number(el.attrs.tempo);
      else if (el.tag === 'note') {
        if (kid(el, 'grace') || kid(el, 'cue')) continue; // grace notes take no time
        const dur = Number(kt(el, 'duration') || 0);
        const isChord = !!kid(el, 'chord');
        const start = isChord ? lastStart : cur;
        if (!isChord) { lastStart = cur; cur += dur; maxPos = Math.max(maxPos, cur); }
        const where = { staff: Number(kt(el, 'staff') || 1), voice: kt(el, 'voice') || '1' };
        if (kid(el, 'rest')) {
          if (dur > 0) { const r = { staff: where.staff, voice: where.voice, start: start / div, dur: dur / div }; m.rests.push(r); items.push({ ...where, gs: start, dur, ref: r }); }
          continue;
        }
        const p = kid(el, 'pitch'); if (!p) continue; // unpitched
        const step = kt(p, 'step'), oct = Number(kt(p, 'octave')), alt = Math.round(Number(kt(p, 'alter') || 0));
        if (!(step in STEP) || !Number.isFinite(oct)) continue;
        const ties = [...kids(el, 'tie'), ...kids(kid(el, 'notations'), 'tied')].map((t) => t.attrs.type);
        const com = el.kids.find((k) => k.tag === '#comment' && /imgpos/.test(k.text));
        const pos = com && /imgpos:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(com.text);
        const nt = {
          staff: where.staff, voice: where.voice, step, alt, oct,
          pitch: step + (ACC[alt] ?? '') + oct, midi: STEP[step] + alt + (oct + 1) * 12,
          start: start / div, dur: dur / div, tie: ties.includes('start') ? 1 : 0,
          x: pos ? Number(pos[1]) : null, y: pos ? Number(pos[2]) : null,
        };
        m.notes.push(nt);
        items.push({ ...where, gs: start, dur, ref: nt });
      }
    }
    const end = retime(items, div);
    m.len = (end != null ? end : maxPos) / div;
    // A whole-measure rest (the only thing a voice has, from the start) looks the same in a short measure.
    // The reader gives it a full measure, so it does not decide how long the measure is.
    const perVoice = new Map();
    for (const it of items) perVoice.set(`${it.staff}|${it.voice}`, (perVoice.get(`${it.staff}|${it.voice}`) || 0) + 1);
    const counted = items.filter((it) => !(!('pitch' in it.ref) && it.ref.start === 0 && perVoice.get(`${it.staff}|${it.voice}`) === 1));
    if (counted.length && counted.length < items.length) m.len = Math.max(...counted.map((it) => it.ref.start + it.ref.dur));
    m.clefs = { ...clefs };
    out.push(m);
  }
  return { measures: out, staves, tempo };
}

/**
 * Systems with more than two staves. A hymn refrain can have three staves that sound together: the melody alone,
 * a second treble staff (alto), and the bass staff (tenor and bass). When a page mixes such a system with normal
 * two-staff systems, the music reader (homr) reads every staff on its own and writes them one after another, as if
 * each staff were the next line of music. The reader also says which staves belong to one system: systems = [1, 1, 1, 3]
 * means three lines alone, then three lines that are one system. Here the lines of one system become one line again,
 * with the staves on top of each other (staff 1, 2, 3 ...). Each joined measure gets the clef of each staff and the
 * part each staff sings (roles). Lines with a different number of measures are not joined (it is not safe).
 * Returns the staff boxes of the joined systems (one box for each system), or null when nothing was joined.
 */
export function joinSystems(ms, systems, staffs) {
  if (!Array.isArray(systems) || !systems.length || systems.some((k) => !Number.isInteger(k) || k < 1) || systems.every((k) => k === 1)) return null;
  const lines = [];
  ms.forEach((m, i) => { if (i === 0 || m.newSystem) lines.push([]); lines[lines.length - 1].push(m); });
  if (systems.reduce((a, k) => a + k, 0) !== lines.length) return null;
  const out = [], boxes = [];
  let li = 0;
  for (const k of systems) {
    const group = lines.slice(li, li + k);
    const gBoxes = Array.isArray(staffs) ? staffs.slice(li, li + k).filter(Array.isArray) : [];
    li += k;
    const same = group.every((l) => l.length === group[0].length);
    if (k === 1 || !same) {
      for (const l of group) out.push(...l);
      for (const b of gBoxes) boxes.push(b);
      continue;
    }
    // how many staves each line uses (a grand staff uses two)
    const used = group.map((l) => Math.max(1, ...l.flatMap((m) => [...m.notes.map((n) => n.staff), ...m.rests.map((r) => r.staff)])));
    const total = used.reduce((a, u) => a + u, 0);
    group[0].forEach((m0, j) => {
      const notes = [], rests = [], clefs = {};
      let off = 0;
      group.forEach((l, q) => {
        const m = l[j];
        for (const n of m.notes) notes.push({ ...n, staff: n.staff + off });
        for (const r of m.rests) rests.push({ ...r, staff: r.staff + off });
        for (let st = 1; st <= used[q]; st++) clefs[st + off] = (m.clefs || {})[st] || (used[q] === 2 && st === 2 ? 'F' : 'G');
        off += used[q];
      });
      const key = group.map((l) => l[j].key).find(Boolean) || null;
      const time = group.map((l) => l[j].time).find(Boolean) || null;
      // a staff that only rests (a whole-measure rest) does not decide the length of the measure
      const sounding = group.filter((l) => l[j].notes.length);
      const len = Math.max(...(sounding.length ? sounding : group).map((l) => l[j].len || 0));
      out.push({ ...m0, notes, rests, key, time, clefs, roles: staffRoles(total, clefs), len });
    });
    if (gBoxes.length) {
      const y0 = Math.min(...gBoxes.map((b) => b[2] - b[4] / 2)), y1 = Math.max(...gBoxes.map((b) => b[2] + b[4] / 2));
      const x0 = Math.min(...gBoxes.map((b) => b[1] - b[3] / 2)), x1 = Math.max(...gBoxes.map((b) => b[1] + b[3] / 2));
      boxes.push([1, (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0]);
    }
  }
  ms.splice(0, ms.length, ...out);
  return boxes;
}

/** The part (S, A, T, B) each staff of a system with three or more staves sings, from the clefs. */
export function staffRoles(n, clefs) {
  const c = (k) => clefs[k] || (k === n ? 'F' : 'G');
  if (n === 3) return c(2) === 'F' ? { 1: 'SA', 2: 'T', 3: 'B' } : { 1: 'S', 2: 'A', 3: 'TB' }; // melody + alto + men, or women + tenor + bass
  if (n === 4) return { 1: 'S', 2: 'A', 3: 'T', 4: 'B' };
  const r = {};
  for (let k = 1; k <= n; k++) r[k] = k === 1 ? 'SA' : k === n ? 'TB' : c(k) === 'F' ? 'T' : 'A';
  return r;
}

/**
 * A time signature that the reader misread (for example 3/4 for a printed 4/4). The barlines show the real length:
 * when most measures inside the lines (not the first or last measure of a line, which can be split) are longer or
 * shorter than the time signature says, the time signature follows the measures. Only when the time signature is
 * read once (a song that changes its time is left alone).
 */
export function fixTimeSignature(ms) {
  const at = ms.findIndex((m) => m.time);
  if (at < 0 || ms.some((m, i) => i > at && m.time)) return;
  const t = ms[at].time, full = (t[0] * 4) / t[1];
  const lens = [];
  ms.forEach((m, i) => {
    if (i === 0 || i === ms.length - 1 || m.newSystem || (ms[i + 1] && ms[i + 1].newSystem) || !(m.len > 0)) return;
    lens.push(round(m.len));
  });
  if (lens.length < 4) return;
  const count = new Map();
  for (const l of lens) count.set(l, (count.get(l) || 0) + 1);
  const [L, c] = [...count].sort((a, b) => b[1] - a[1])[0];
  if (Math.abs(L - full) < 0.01 || c < lens.length * 0.6 || L < 1 || L > 8) return;
  const nt = t[1] === 8 || !Number.isInteger(L) ? [Math.round(L * 2), 8] : [L, 4];
  for (const m of ms) if (m.time) m.time = nt;
}

const SHARP_ORDER = 'FCGDAEB', FLAT_ORDER = 'BEADGCF';
const keyAlt = (fifths, step) => (fifths > 0 && SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : fifths < 0 && FLAT_ORDER.slice(0, -fifths).includes(step) ? -1 : 0);

/**
 * A key signature that the reader misread on one line of music. The reader reads the key again at the start of each line.
 * When one line has a different key from the line before AND the line after (and those two agree), the reader misread it:
 * hymns do not change key for one line and then change back. The notes of that line that follow the misread key are
 * changed to follow the real key (for example every C becomes C sharp again in D major).
 * Only a line between two lines is changed: the first line sets the key, and a hymn can really change key for its last
 * line or verse.
 */
export function fixKeyMisreads(ms) {
  const sys = [];
  let key = null;
  ms.forEach((m, i) => {
    if (m.key) key = m.key;
    if (i === 0 || m.newSystem) sys.push({ first: i, measures: [], key: key ? key.fifths : 0, inner: false });
    const cur = sys[sys.length - 1];
    if (m.key && i !== cur.first) cur.inner = true; // a key change inside the line: leave this line alone
    cur.measures.push(i);
  });
  for (let k = 1; k < sys.length - 1; k++) {
    const s = sys[k], nx = sys[k + 1];
    const before = sys[k - 1].key;
    if (s.inner || s.key === before || nx.key !== before) continue;
    for (const i of s.measures) for (const n of ms[i].notes) {
      if (!n.step || n.alt !== keyAlt(s.key, n.step)) continue; // a printed accidental: keep it
      const alt = keyAlt(before, n.step);
      if (alt === n.alt) continue;
      n.midi += alt - n.alt; n.alt = alt; n.pitch = n.step + (ACC[alt] ?? '') + n.oct;
    }
    ms[s.first].key = null;
    const back = ms[nx.first];
    if (back.key && back.key.fifths === before) back.key = null;
    s.key = before;
  }
}

/**
 * Repairs the timing of one measure. The music reader writes the notes column by column (the notes that start together)
 * and moves its clock by the length of one note of each column. When it reads that one note too short or too long,
 * every later note of EVERY voice starts too early or too late, and the sheet gets rests that are not printed.
 * Here each voice keeps its own clock (the sum of its own note lengths). At each column the voices vote on the start time;
 * the start most voices agree on wins (the reader's own clock breaks a tie). A voice that does not agree has a wrong note
 * length just before: that note is made to end at the column. A hole where the other part of the staff starts a note is
 * not closed (it is a unison: one head for two parts, see fillUnisons).
 * items: [{ staff, voice, gs (reader start), dur, ref }] in reading order, times in divisions. Changes ref.start and ref.dur
 * (in beats, divided by div). Returns the new length of the measure in divisions, or null when nothing was changed.
 */
export function retime(items, div) {
  if (items.length < 2) return null;
  const cols = new Map();
  for (const it of items) { if (!cols.has(it.gs)) cols.set(it.gs, []); cols.get(it.gs).push(it); }
  const order = [...cols.keys()].sort((a, b) => a - b);
  const key = (it) => `${it.staff}|${it.voice}`;
  const clock = new Map(), last = new Map();
  const tol = div / 96;
  let changed = false;
  for (const gs of order) {
    const col = cols.get(gs);
    const voices = [...new Set(col.map(key))];
    // the vote: each voice's own clock (voices seen before), plus the reader's clock with half a vote
    const votes = new Map();
    const vote = (t, w) => { const k = Math.round(t / tol); votes.set(k, (votes.get(k) || 0) + w); };
    for (const v of voices) if (clock.has(v)) vote(clock.get(v), 1);
    vote(gs, 0.5);
    let best = null, bestW = -1;
    for (const [k, w] of votes) if (w > bestW + 1e-9 || (Math.abs(w - bestW) < 1e-9 && Math.abs(k * tol - gs) < Math.abs(best * tol - gs))) { best = k; bestW = w; }
    const start = best * tol;
    for (const v of voices) {
      let at = start;
      const c = clock.get(v), prev = last.get(v);
      if (c != null && Math.abs(c - start) > tol / 2 && prev) {
        const [staff] = v.split('|');
        // a unison hole: the other part of this staff starts a note where this voice stopped
        const unison = c < start && items.some((o) => key(o) !== v && `${o.staff}` === staff && o.newStart != null && Math.abs(o.newStart - c) <= tol / 2);
        const fixed = start - prev[0].newStart;
        if (!unison && fixed > tol) { for (const o of prev) o.newDur = fixed; changed = true; }
        else if (c > start) at = c; // cannot make the note before shorter: keep this voice's own time
      }
      for (const it of col.filter((o) => key(o) === v)) { it.newStart = at; if (Math.abs(at - it.gs) > tol / 2) changed = true; }
      const mine = col.filter((o) => key(o) === v);
      clock.set(v, at + Math.max(...mine.map((o) => o.dur)));
      last.set(v, mine);
    }
  }
  if (!changed) return null;
  let end = 0;
  for (const it of items) {
    const st = it.newStart ?? it.gs, d = it.newDur ?? it.dur;
    it.ref.start = st / div; it.ref.dur = d / div;
    end = Math.max(end, st + d);
  }
  return end;
}

/**
 * Gives each note a voice: S, A, T or B. Upper staff: S (top line) and A (lower line). Lower staff: T and B.
 * When the reader puts two voices on one staff, the higher one is S/T. When a note has two heads on one stem, the top head is S/T.
 * A single line on a staff (a melody or a piano bass line) stays one voice: S on the upper staff, B on the lower staff.
 */
function assignVoices(m, staffCount) {
  const res = [];
  const staffs = [...new Set(m.notes.map((n) => n.staff))].sort((a, b) => a - b);
  for (const st of staffs) {
    const role = m.roles && m.roles[st];
    const ns = m.notes.filter((n) => n.staff === st);
    if (role && role.length === 1) { for (const n of ns) res.push([role, n.pitch, round(n.start), round(n.dur), n.tie, n]); continue; } // a staff for one part
    const lowerStaff = role ? role === 'TB' : staffCount >= 2 && st === Math.max(...staffs, 2);
    const [UP, LO] = role ? [role[0], role[1]] : staffCount >= 2 && st >= 2 ? ['T', 'B'] : ['S', 'A'];
    const single = lowerStaff ? LO : UP;
    const voices = [...new Set(ns.map((n) => n.voice))];
    const avg = (v) => { const xs = ns.filter((n) => n.voice === v); return xs.reduce((a, n) => a + n.midi, 0) / xs.length; };
    voices.sort((a, b) => avg(b) - avg(a)); // highest first
    // chords: notes of one xml voice that start together
    const chords = [];
    for (const v of voices) {
      const byStart = new Map();
      for (const n of ns.filter((x) => x.voice === v)) { const k = round(n.start); if (!byStart.has(k)) byStart.set(k, []); byStart.get(k).push(n); }
      for (const [s, list] of byStart) chords.push({ v, s, list: list.sort((a, b) => b.midi - a.midi) });
    }
    const multi = chords.filter((c) => c.list.length > 1).length;
    const twoLines = voices.length >= 2 || multi > 0; // this staff carries two parts in this measure
    const overlaps = (c, other) => chords.some((o) => o.v === other && o.s < c.s + c.list[0].dur - 1e-6 && o.s + o.list[0].dur > c.s + 1e-6);
    // one part sings and the other part of the staff has a printed rest: the reader's voice numbers tell which part sings
    // (voice 1 / 5 is the upper part, voice 2 / 6 the lower part)
    const restVoice = voices.length === 1 && (m.rests || []).find((r) => r.staff === st && r.voice != null && r.voice !== voices[0]);
    const onlyPart = restVoice ? (Number(voices[0]) < Number(restVoice.voice) ? 'up' : 'lo') : null;
    for (const c of chords) {
      const role = voices.length >= 2 ? (c.v === voices[0] ? 'up' : 'lo') : onlyPart && c.list.length === 1 ? onlyPart : 'both';
      const put = (n, v) => res.push([v, n.pitch, round(n.start), round(n.dur), n.tie, n]);
      if (c.list.length >= 2) { // two heads on one stem: top = upper part, bottom = lower part
        if (role === 'up' && voices.length >= 2) { put(c.list[0], UP); c.list.slice(1).forEach((n) => put(n, LO)); }
        else if (role === 'lo') { put(c.list[c.list.length - 1], LO); c.list.slice(0, -1).forEach((n) => put(n, UP)); }
        else { put(c.list[0], UP); c.list.slice(1).forEach((n) => put(n, LO)); }
      } else {
        const n = c.list[0];
        if (role === 'up') put(n, UP);
        else if (role === 'lo') put(n, LO);
        else if (twoLines) {
          // one head in a measure that otherwise has two parts on this staff: both parts sing it (unison)
          const other = voices.length >= 2 ? overlaps(c, voices.find((v) => v !== c.v)) : false;
          if (other) put(n, single); else { put(n, UP); put(n, LO); }
        } else put(n, single);
      }
    }
  }
  return res;
}

/**
 * Unisons. When two parts on one staff sing the same note, a hymnal prints ONE note head with two stems.
 * The reader sees one note and gives it to one part only, so the other part has a hole (the clean sheet would show a rest).
 * A hole is filled with the other part's notes when: the reader saw no rest symbol there on this staff, and those notes
 * fit inside the hole. A part with no notes in a whole measure gets all the other part's notes, but only on a staff that
 * carries two parts in most measures of the page (a melody line alone stays alone).
 */
export function fillUnisons(ms, voiced) {
  const STAFF_PAIRS = [['S', 'A'], ['T', 'B']];
  // which staff pairs carry two parts on this page
  const twoPart = STAFF_PAIRS.map(([a, b]) => {
    const both = voiced.filter((vs) => vs.some((x) => x[0] === a) && vs.some((x) => x[0] === b)).length;
    const any = voiced.filter((vs) => vs.some((x) => x[0] === a || x[0] === b)).length;
    return any > 0 && both / any >= 0.5;
  });
  ms.forEach((m, i) => {
    const vs = voiced[i];
    const len = m.len > 0 ? m.len : Math.max(0, ...vs.map((x) => x[2] + x[3]));
    STAFF_PAIRS.forEach((pair, k) => {
      if (m.roles && !Object.values(m.roles).includes(pair.join(''))) return; // the two parts are on different staves
      const staffOf = (x) => (x[5] && x[5].staff) || null;
      const pn = vs.filter((x) => pair.includes(x[0]));
      if (!pn.length) return;
      const staff = staffOf(pn[0]);
      const restAt = (a, b) => (m.rests || []).some((r) => (staff == null || r.staff === staff) && r.start < b - 0.01 && r.start + r.dur > a + 0.01);
      for (const [X, Y] of [pair, [pair[1], pair[0]]]) {
        const xs = pn.filter((x) => x[0] === X).sort((p, q) => p[2] - q[2]);
        const ys = pn.filter((x) => x[0] === Y).sort((p, q) => p[2] - q[2]);
        if (!ys.length) continue;
        if (!xs.length) {
          if (twoPart[k] && !restAt(0, len)) for (const y of ys) vs.push([X, ...y.slice(1)]);
          continue;
        }
        let t = 0; const gaps = [];
        for (const x of xs) { if (x[2] > t + 0.01) gaps.push([t, x[2]]); t = Math.max(t, x[2] + x[3]); }
        if (t < len - 0.01) gaps.push([t, len]);
        for (const [a, b] of gaps) {
          if (restAt(a, b)) continue; // the reader saw a rest: a real rest
          for (const y of ys) if (y[2] >= a - 0.01 && y[2] + y[3] <= b + 0.01) vs.push([X, ...y.slice(1)]);
        }
      }
    });
  });
}

/** Measure boxes on the picture (0..1000) from the note positions and the staff positions. Returns an array (null when unknown). */
function measureBoxes(ms, staffs, imgW, imgH) {
  const boxes = ms.map(() => null);
  if (!imgW || !imgH) return boxes;
  // systems: from <print new-system>, or the first measure
  const sys = []; let curSys = -1;
  ms.forEach((m, i) => { if (i === 0 || m.newSystem) { sys.push([]); curSys++; } sys[curSys].push(i); });
  // system boxes from the staff list (normalized centers and sizes), top to bottom
  const sboxes = (staffs || []).map(([, cx, cy, w, h]) => ({ y0: cy - h / 2, y1: cy + h / 2, x0: cx - w / 2, x1: cx + w / 2 })).sort((a, b) => a.y0 - b.y0);
  const merged = [];
  for (const b of sboxes) { const last = merged[merged.length - 1]; if (last && b.y0 < last.y1 - 0.002 && b.y0 - last.y0 < (last.y1 - last.y0) * 0.6) { last.y1 = Math.max(last.y1, b.y1); last.x0 = Math.min(last.x0, b.x0); last.x1 = Math.max(last.x1, b.x1); } else merged.push({ ...b }); }
  sys.forEach((list) => {
    const pts = list.flatMap((i) => ms[i].notes.filter((n) => n.x != null)).map((n) => ({ x: n.x / imgW, y: n.y / imgH }));
    if (!pts.length) return;
    const midY = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    let sb = merged.find((b) => midY >= b.y0 - 0.01 && midY <= b.y1 + 0.01);
    if (!sb) { const ys = pts.map((p) => p.y), xs = pts.map((p) => p.x); sb = { y0: Math.min(...ys) - 0.02, y1: Math.max(...ys) + 0.02, x0: Math.min(...xs) - 0.05, x1: Math.max(...xs) + 0.03 }; }
    const span = list.map((i) => { const xs = ms[i].notes.filter((n) => n.x != null).map((n) => n.x / imgW); return xs.length ? [Math.min(...xs), Math.max(...xs)] : null; });
    let left = sb.x0;
    list.forEach((i, k) => {
      const nextSpan = span.slice(k + 1).find(Boolean);
      let right;
      if (k === list.length - 1 || !nextSpan) right = sb.x1; // the last measure of the line ends at the end of the staff
      else if (span[k]) right = (span[k][1] + nextSpan[0]) / 2; // halfway between the last note and the next measure's first note
      else right = nextSpan[0] - 0.01;
      const norm = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1000);
      if (right > left + 0.005) boxes[i] = [norm(sb.y0), norm(left), norm(sb.y1), norm(right)];
      left = Math.max(left, right);
    });
  });
  return boxes;
}

// ---------- lyrics ----------
const median = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };
const SHORT_WORDS = new Set(['a', 'A', 'I', 'O', 'o']); // one-letter words; other single letters are noise from the notes

/** One line of words -> syllables {text, x0, x1, y0, y1, cont}. cont = a hyphen follows (the word goes on). */
export function syllables(words) {
  const out = [];
  for (const w of words) {
    let [t, score, x0, y0, x1, y1] = w;
    t = String(t).trim();
    if (/^[-‐-–_]+$/.test(t)) { if (/[-‐-–]/.test(t) && out.length) out[out.length - 1].cont = true; continue; }
    const num = /^\(?\d+[.)]\s*/.exec(t); // a verse number like "1." in front of the first word
    if (num) { const cut = num[0].length / t.length; x0 += (x1 - x0) * cut; t = t.slice(num[0].length); }
    if (!t || !/\p{L}/u.test(t)) continue;
    const parts = t.split(/[-‐‑]/);
    const total = parts.reduce((a, p) => a + Math.max(1, p.length), 0);
    let at = x0;
    parts.forEach((p, j) => {
      const w2 = ((x1 - x0) * Math.max(1, p.length)) / total;
      if (j > 0 && out.length) out[out.length - 1].cont = true;
      if (p && /\p{L}/u.test(p)) out.push({ text: p, x0: at, x1: at + w2, y0, y1, cont: false });
      at += w2;
    });
  }
  // A single letter is a word ("a", "I", "O") or a part of a word with a hyphen ("e - lec - tion"). Other single letters are noise from the notes.
  return out.filter((s, i) => s.text.length > 1 || SHORT_WORDS.has(s.text) || s.cont || (i > 0 && out[i - 1].cont));
}

/** Puts syllables on notes, left to right. Returns [[syllable index, note index]] with the smallest total distance. */
export function alignSyllables(sx, nx) {
  const k = sx.length, n = nx.length;
  const gaps = nx.slice(1).map((x, i) => x - nx[i]).filter((d) => d > 1e-4);
  const sp = Math.max(0.008, median(gaps) || 0.03);
  const DROP = 1.6;
  const cost = (i, j) => { const d = Math.abs(sx[i] - nx[j]) / sp; return d > 2.5 ? Infinity : d; };
  const dp = Array.from({ length: k + 1 }, (_, i) => new Float64Array(n + 1).fill(i * DROP));
  const how = Array.from({ length: k + 1 }, () => new Uint8Array(n + 1)); // 1 = skip note, 2 = drop syllable, 3 = match
  for (let i = 1; i <= k; i++) {
    for (let j = 1; j <= n; j++) {
      let best = dp[i][j - 1], h = 1;
      if (dp[i - 1][j] + DROP < best) { best = dp[i - 1][j] + DROP; h = 2; }
      const c = dp[i - 1][j - 1] + cost(i - 1, j - 1);
      if (c < best) { best = c; h = 3; }
      dp[i][j] = best; how[i][j] = h;
    }
  }
  const pairs = [];
  for (let i = k, j = n; i > 0 && j >= 0;) {
    if (j === 0) { i--; continue; }
    const h = how[i][j];
    if (h === 3) { pairs.push([i - 1, j - 1]); i--; j--; } else if (h === 2) i--; else j--;
  }
  return { pairs: pairs.reverse(), spacing: sp };
}

/**
 * Lyric words from the reader -> syllables on the melody notes.
 * ms: measures (with newSystem), voiced: assignVoices() result of each measure, bands: [{sys, staff, words}] (positions 0..1).
 * Gives back one list per measure: [[verse, start, text, kind, box]]. verse 0 = the same words for every verse (a refrain).
 * kind: s = a whole word, b / m / e = first, middle, last part of a word. box = [y0, x0, y1, x1] on the picture (0..1000).
 */
export function attachLyrics(ms, voiced, bands, imgW, imgH) {
  const per = ms.map(() => []);
  if (!Array.isArray(bands) || !bands.length || !imgW || !imgH) return per;
  const sys = []; let cur = -1;
  ms.forEach((m, i) => { if (i === 0 || m.newSystem) { sys.push([]); cur++; } sys[cur].push(i); });
  const linesOf = new Map(); // system -> accepted lines [{y, items:[{mi, start, text, kind, box}]}]
  for (const band of bands) {
    const list = sys[band.sys];
    if (!list || !Array.isArray(band.words)) continue;
    // the melody: the highest voice on the staff above the words
    const onStaff = list.flatMap((mi) => voiced[mi].filter((x) => x[5].staff === band.staff && x[5].x != null).map((x) => ({ mi, x })));
    if (!onStaff.length) continue;
    const avg = {};
    for (const { x } of onStaff) (avg[x[0]] = avg[x[0]] || []).push(x[5].midi);
    const melody = Object.keys(avg).sort((a, b) => median(avg[b]) - median(avg[a]))[0];
    const onsets = [];
    let prev = null;
    for (const mi of list) {
      const byStart = new Map();
      for (const x of voiced[mi]) if (x[0] === melody && x[5].staff === band.staff && x[5].x != null) { const k = x[2]; if (!byStart.has(k)) byStart.set(k, []); byStart.get(k).push(x); }
      for (const [start, xs] of [...byStart].sort((a, b) => a[0] - b[0])) {
        const top = xs.sort((a, b) => b[5].midi - a[5].midi)[0];
        const held = prev && prev.tie && prev.midi === top[5].midi; // the second note of a tie is not sung again
        prev = { tie: top[4], midi: top[5].midi };
        if (held) continue;
        onsets.push({ mi, start, x: xs.reduce((a, q) => a + q[5].x, 0) / xs.length / imgW });
      }
    }
    if (onsets.length < 2) continue;
    // words -> lines (by height on the page)
    const words = band.words.filter((w) => Array.isArray(w) && w.length >= 6 && !/:$/.test(String(w[0]).trim()));
    const hs = words.filter((w) => /\p{L}{2,}/u.test(w[0])).map((w) => w[5] - w[3]);
    const lineH = median(hs) || 0.01;
    const sorted = words.map((w) => ({ w, cy: (w[3] + w[5]) / 2 })).sort((a, b) => a.cy - b.cy);
    const groups = [];
    for (const it of sorted) {
      const g = groups[groups.length - 1];
      if (g && Math.abs(it.cy - g.cy) < lineH * 0.55) { g.items.push(it.w); g.cy = (g.cy * (g.items.length - 1) + it.cy) / g.items.length; } else groups.push({ cy: it.cy, items: [it.w] });
    }
    for (const g of groups) {
      const syl = syllables(g.items.sort((a, b) => a[2] - b[2]));
      if (syl.length < 2) continue;
      const { pairs, spacing } = alignSyllables(syl.map((s) => (s.x0 + s.x1) / 2), onsets.map((o) => o.x));
      if (pairs.length < 2 || pairs.length < syl.length * 0.6) continue;
      const meanCost = pairs.reduce((a, [i, j]) => a + Math.abs((syl[i].x0 + syl[i].x1) / 2 - onsets[j].x), 0) / pairs.length / spacing;
      if (meanCost > 0.8) continue;
      const items = pairs.map(([i, j]) => {
        const s = syl[i], before = i > 0 && syl[i - 1].cont;
        const kind = s.cont ? (before ? 'm' : 'b') : before ? 'e' : 's';
        const box = [s.y0, s.x0, s.y1, s.x1].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 1000));
        return { mi: onsets[j].mi, start: onsets[j].start, text: s.text, kind, box };
      });
      if (!linesOf.has(band.sys)) linesOf.set(band.sys, []);
      linesOf.get(band.sys).push({ y: g.cy, items });
    }
  }
  const verses = Math.max(0, ...[...linesOf.values()].map((l) => l.length));
  for (const lines of linesOf.values()) {
    lines.sort((a, b) => a.y - b.y);
    lines.forEach((ln, idx) => {
      const verse = lines.length === 1 && verses > 1 ? 0 : idx + 1;
      for (const it of ln.items) per[it.mi].push([verse, it.start, it.text, it.kind, it.box]);
    });
  }
  for (const l of per) l.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  return per;
}

/**
 * MusicXML text -> page result for buildSong().
 * opts: { staffs: [[cls, cx, cy, w, h], ...] from the reader, width, height: the picture size in pixels (for the measure boxes),
 *         tempo: the printed tempo the reader found, lyrics: the lyric words the reader found [{sys, staff, words}],
 *         systems: how many staves (lines in the MusicXML) each system has, from the reader (see joinSystems) }
 */
export function musicXmlToPage(xml, opts = {}) {
  const doc = parseXml(String(xml || ''));
  const score = find(doc, 'score-partwise');
  if (!score) throw new Error('The music reader gave no music.');
  const parts = kids(score, 'part');
  if (!parts.length) throw new Error('The music reader found no music in this picture.');
  const title = kt(find(score, 'work'), 'work-title') || kt(score, 'movement-title') || null;
  const composer = (kids(find(score, 'identification'), 'creator').find((c) => c.attrs.type === 'composer') && text(kids(find(score, 'identification'), 'creator').find((c) => c.attrs.type === 'composer'))) || null;
  // homr gives one part (a grand staff). With more parts, the first part is the upper staff and the others go below.
  const read = parts.map(readPart);
  const base = read[0];
  const n = Math.max(...read.map((r) => r.measures.length));
  const ms = [];
  for (let i = 0; i < n; i++) {
    const m0 = base.measures[i] || { notes: [], rests: [], key: null, time: null, newSystem: false, len: 0 };
    const notes = [], rests = [];
    let staffOffset = 0;
    read.forEach((r) => {
      const mm = r.measures[i];
      if (mm) { for (const nt of mm.notes) notes.push({ ...nt, staff: nt.staff + staffOffset }); for (const rs of mm.rests || []) rests.push({ ...rs, staff: rs.staff + staffOffset }); }
      staffOffset += r.staves;
    });
    ms.push({ ...m0, notes, rests, len: Math.max(...read.map((r) => (r.measures[i] ? r.measures[i].len : 0))) });
  }
  const joined = read.length === 1 ? joinSystems(ms, opts.systems, opts.staffs) : null;
  fixKeyMisreads(ms);
  fixTimeSignature(ms);
  const staffCount = read.reduce((a, r) => a + r.staves, 0);
  const firstKey = ms.find((m) => m.key)?.key || { fifths: 0, mode: 'major' };
  const firstTime = ms.find((m) => m.time)?.time || [4, 4];
  const boxes = measureBoxes(ms, joined || opts.staffs, opts.width, opts.height);
  let curTime = firstTime;
  const voiced = ms.map((m) => assignVoices(m, staffCount));
  fillUnisons(ms, voiced);
  const lyr = attachLyrics(ms, voiced, opts.lyrics, opts.width, opts.height);
  const measures = ms.map((m, i) => {
    if (m.time) curTime = m.time;
    const o = { notes: voiced[i].map((x) => x.slice(0, 5)) };
    if (lyr[i].length) o.lyrics = lyr[i];
    if (i > 0 && m.key) o.key = m.key;
    if (i > 0 && m.time) o.time = m.time;
    const full = (curTime[0] * 4) / curTime[1];
    // a short measure: notes and printed rests fill only this much. The first measure of a page is a pickup when the
    // page is the first page; on a later page it can be the second part of a measure split over the page break.
    if (m.len > 0 && m.len < full - 0.01) { o.len = round(m.len); if (i === 0) o.pickup = true; }
    else if (m.len >= full - 0.01 && ms[i + 1] && ms[i + 1].newSystem && ms[i + 1].len > 0 && ms[i + 1].len < full - 0.01) {
      // The reader sometimes sees a rest at the end of a line where none is printed. When the measure ends with rests
      // only, and the first measure of the next line is exactly as long as these rests, the measure is split over the
      // two lines and the rests are a misreading.
      const noteEnd = Math.max(0, ...m.notes.map((n) => n.start + n.dur));
      const restsAfter = (m.rests || []).filter((r) => r.start + r.dur > noteEnd + 0.01 && !(r.start < 0.01 && r.dur >= full - 0.01)); // not a whole-measure rest
      if (noteEnd > 0 && restsAfter.length && restsAfter.every((r) => r.start >= noteEnd - 0.01) && Math.abs(noteEnd + ms[i + 1].len - full) < 0.02) o.len = round(noteEnd);
    }
    if (i > 0 && m.newSystem) o.nl = 1; // a new line of music starts here
    if (boxes[i]) o.box = boxes[i];
    return o;
  });
  // The tempo in the MusicXML comes first. homr writes none, so the reader also gives the printed tempo it read (opts.tempo).
  const printed = Number(opts.tempo) >= 30 && Number(opts.tempo) <= 240 ? Number(opts.tempo) : null;
  const tempo = read.map((r) => r.tempo).find((t) => t != null) ?? printed;
  return { title, composer, key: firstKey, time: firstTime, tempoQuarterBpm: tempo, measures };
}
