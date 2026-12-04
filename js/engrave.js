// engrave.js - makes a clean sheet (MEI music code) from the song notes. Pure code, no browser needed.
// Verovio draws the MEI. Every note and rest gets an id, so the app can colour the playing notes and start from a tapped note.
import { VOICES, tsLen } from './score.js';

export const TPQ = 48; // ticks in one quarter note
// Normal note lengths in ticks: whole, dotted half, half, dotted quarter, quarter, dotted eighth, eighth, dotted 16th, 16th, dotted 32nd, 32nd, 64th
const STD = [192, 144, 96, 72, 48, 36, 24, 18, 12, 9, 6, 3];
const INFO = { 192: [1, 0], 144: [2, 1], 96: [2, 0], 72: [4, 1], 48: [4, 0], 36: [8, 1], 24: [8, 0], 18: [16, 1], 12: [16, 0], 9: [32, 1], 6: [32, 0], 3: [64, 0] };
const TRIP = new Set([8, 16, 32, 64]); // lengths of a triplet note (3 in the time of 2)
const SHARPS = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLATS = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
const ACC = { '-2': 'ff', '-1': 'f', 0: 'n', 1: 's', 2: 'ss' };
const STAFF_OF = { S: 0, A: 0, T: 1, B: 1 };
const STEM = { S: 'up', A: 'down', T: 'up', B: 'down' };

/** "F#4" -> {letter:'F', alter:1, oct:4} */
export function parsePitch(p) {
  const m = /^([A-Ga-g])([#b♯♭x]{0,2})(-?\d)$/.exec(String(p).trim());
  if (!m) return null;
  let alter = 0;
  for (const ch of m[2]) alter += ch === '#' || ch === '♯' ? 1 : ch === 'x' ? 2 : -1;
  return { letter: m[1].toUpperCase(), alter, oct: parseInt(m[3], 10) };
}

export function keyAlter(fifths, letter) {
  if (fifths > 0) return SHARPS.slice(0, fifths).includes(letter) ? 1 : 0;
  if (fifths < 0) return FLATS.slice(0, -fifths).includes(letter) ? -1 : 0;
  return 0;
}
const keySig = (f) => (f === 0 ? '0' : Math.abs(f) + (f > 0 ? 's' : 'f'));
const isCompound = (ts) => ts[1] === 8 && ts[0] % 3 === 0 && ts[0] >= 6;
const beatTicks = (ts) => (isCompound(ts) ? 72 : 48);

/** Split a length (ticks) that starts at tick t into normal note lengths. A note shorter than a beat does not cross a beat line. A note of a beat or more starts on a beat. */
export function pieces(t, dur, beat = 48) {
  const out = [];
  let left = dur;
  while (left >= 3) {
    let pick = 0;
    for (const p of STD) {
      if (p > left) continue;
      const off = t % beat;
      if (p >= beat ? off === 0 : off + p <= beat) { pick = p; break; }
    }
    if (!pick) pick = STD.find((p) => p <= left) || 3;
    out.push(pick); t += pick; left -= pick;
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Which staves the song needs. Returns null if there is nothing to draw. */
function staffPlan(song) {
  let hi = false, lo = false;
  for (const m of song.measures) for (const n of m.notes) { if (STAFF_OF[n.v] === 0) hi = true; else lo = true; }
  if (!hi && !lo) return null;
  return { hi, lo, count: (hi ? 1 : 0) + (lo ? 1 : 0), staffNo: { hi: hi ? 1 : 0, lo: hi && lo ? 2 : 1 } };
}

/**
 * song: from buildSong(). Returns { mei, notes, rests, byMeasure, startOf } or null.
 * notes: [{id, v, m, abs, dur, midi}] in quarter-note units (abs = beat from the start of the song).
 */
export function engrave(song, opts = {}) {
  const plan = staffPlan(song);
  if (!plan) return null;
  const noteList = [], restList = [];
  const trees = []; // per measure: { m, pickup, layers: [{staff, voice, items}] }
  const staffNodes = []; // all note objects per [measure][staff], for accidentals

  let idc = 0;
  const mkNote = (m, v, pitchStr, midi, abs, durTicks) => {
    const pp = parsePitch(pitchStr);
    const o = { t: 'note', id: `n${m.index}${v}${++idc}`, v, midi, pp, tie: '', acc: '' };
    noteList.push({ id: o.id, v, m: m.index, abs, dur: durTicks / TPQ, midi });
    return o;
  };

  for (const m of song.measures) {
    const lenT = Math.round(m.len * TPQ);
    const beat = beatTicks(m.ts);
    const mt = { m, layers: [] };
    for (const v of VOICES) {
      const raw = m.notes.filter((n) => n.v === v && n.pitch && parsePitch(n.pitch))
        .map((n) => ({ s0: n.start * TPQ, e0: (n.start + (n.d0 || n.dur)) * TPQ, n }))
        .filter((x) => Math.round(x.s0) < lenT);
      mt.layers.push({ v, raw, has: raw.length > 0 });
    }
    trees.push(mt);
  }

  // Snap a time (in ticks) to the grid. Plain grid = multiples of 3 (a 64th note). Normal mode also keeps triplet times (multiples of 8).
  const snapT = (t, strict) => {
    const a = Math.round(t / 3) * 3;
    if (strict) return a;
    const b = Math.round(t / 8) * 8;
    return Math.abs(t - b) < Math.abs(t - a) ? b : a;
  };
  // One item per start time (a chord when several notes start together). A note ends where the next one starts.
  const makeItems = (raw, lenT, strict) => {
    const xs = raw.map((x) => { const s0 = snapT(x.s0, strict); return { s: s0, d: Math.max(3, snapT(x.e0, strict) - s0), n: x.n }; })
      .filter((x) => x.s < lenT).sort((a, b) => a.s - b.s);
    const items = [];
    for (const x of xs) {
      const last = items[items.length - 1];
      if (last && last.s === x.s) { if (!last.ns.some((q) => q.midi === x.n.midi)) last.ns.push(x.n); last.d = Math.min(last.d, x.d); continue; }
      items.push({ s: x.s, d: x.d, ns: [x.n] });
    }
    for (let i = 0; i < items.length; i++) {
      const nextS = i + 1 < items.length ? items[i + 1].s : lenT;
      items[i].d = Math.max(strict ? 3 : 1, Math.min(items[i].d, nextS - items[i].s, lenT - items[i].s));
    }
    return items;
  };

  const buildLayer = (m, L, lenT, beat, strict) => {
    const items = makeItems(L.raw, lenT, strict);
    const els = []; // flat list: {kind, s, e, node}
    // fill gaps with rests
    const seq = [];
    let t = 0;
    for (const it of items) {
      if (it.s > t) seq.push({ rest: true, s: t, d: it.s - t });
      seq.push({ rest: false, s: it.s, d: it.d, ns: it.ns });
      t = it.s + it.d;
    }
    if (t < lenT) seq.push({ rest: true, s: t, d: lenT - t });

    const emitPiece = (it, s, dTicks, notated, tupletBase) => {
      const [dur, dots] = INFO[notated] || [4, 0];
      if (it.rest) {
        const id = `r${m.index}${L.v}${++idc}`;
        restList.push({ id, abs: m.startBeat + s / TPQ, m: m.index });
        return { node: { t: 'rest', id, dur, dots }, s, e: s + dTicks, note: false };
      }
      const objs = it.ns.map((n) => mkNote(m, L.v, n.pitch, n.midi, m.startBeat + s / TPQ, dTicks));
      const pc = { notes: objs, abs: m.startBeat + s / TPQ, end: m.startBeat + (s + dTicks) / TPQ, tieNext: it.ns.map((n) => !!n.tie), m: m.index, staff: STAFF_OF[L.v] };
      pieceLog[L.v].push(pc);
      pc.piece = it;
      const node = objs.length === 1 ? Object.assign(objs[0], { dur, dots, stem: STEM[L.v] }) : { t: 'chord', id: `c${m.index}${L.v}${++idc}`, dur, dots, stem: STEM[L.v], notes: objs };
      pc.node = node;
      return { node, s, e: s + dTicks, note: true, notated, pc };
    };

    for (let i = 0; i < seq.length; i++) {
      const it = seq[i];
      // triplets: 3 notes in the time of 2
      if (TRIP.has(it.d)) {
        let done = false;
        for (const u of [16, 8, 32]) {
          const span = u * 3;
          if (it.s % span !== 0) continue;
          let sum = 0, j = i;
          const grp = [];
          while (j < seq.length && sum < span && (seq[j].d === u || seq[j].d === 2 * u) && seq[j].s === it.s + sum) { grp.push(seq[j]); sum += seq[j].d; j++; }
          if (sum !== span) continue;
          const kids = grp.map((g) => emitPiece(g, g.s, g.d, g.d * 3 / 2, true));
          for (const k of kids) { if (k.pc) k.pc.tuplet = true; }
          els.push({ node: { t: 'tuplet', kids: beamKids(kids, 48), num: 3, numbase: 2 }, s: it.s, e: it.s + span, note: false });
          i = j - 1; done = true; break;
        }
        if (done) continue;
      }
      // normal lengths
      const ps = pieces(it.s, it.d, beat);
      let s = it.s;
      const made = [];
      for (let k = 0; k < ps.length; k++) {
        const el = emitPiece(it, s, ps[k], ps[k]);
        if (!it.rest && k > 0) el.pc.splitFrom = made[k - 1].pc;
        made.push(el); els.push(el); s += ps[k];
      }
      if (!it.rest) for (let k = 0; k + 1 < made.length; k++) made[k].pc.splitNext = true;
    }
    // does every piece start where the last one ended, and do they fill the measure?
    let ok = true, at = 0;
    for (const el of els) { if (el.s !== at) ok = false; at = el.e; }
    if (at !== lenT) ok = false;
    return { els: beamTop(els, beat), ok };
  };

  // ---- build the element trees ----
  const pieceLog = {}; // per voice: ordered list of rendered note pieces {notes:[noteObj], abs, end, tieNext:[bool]}
  for (const v of VOICES) pieceLog[v] = [];

  for (const mt of trees) {
    const { m } = mt;
    const lenT = Math.round(m.len * TPQ);
    const beat = beatTicks(m.ts);
    const pickup = m.index === 0 && Math.abs(m.len - tsLen(m.ts)) > 0.02;
    mt.pickup = pickup;
    for (const L of mt.layers) {
      L.whole = !L.has && Math.abs(lenT - Math.round(tsLen(m.ts) * TPQ)) <= 1; // empty, full measure
      if (L.whole) { L.els = [{ node: { t: 'mrest', id: `r${m.index}${L.v}0` }, s: 0, e: lenT, note: false }]; restList.push({ id: `r${m.index}${L.v}0`, abs: m.startBeat, m: m.index }); continue; }
      // First try: keep triplet times. If the pieces do not add up exactly, try again with the plain grid (every time a multiple of a 64th note).
      let res = null;
      for (const strict of [false, true]) {
        const mark = [noteList.length, restList.length, pieceLog[L.v].length];
        res = buildLayer(m, L, lenT, beat, strict);
        if (res.ok || strict) break;
        noteList.length = mark[0]; restList.length = mark[1]; pieceLog[L.v].length = mark[2];
      }
      L.els = res.els;
    }
  }

  // ---- ties ----
  for (const v of VOICES) {
    const log = pieceLog[v];
    for (let i = 0; i < log.length; i++) {
      const a = log[i];
      a.notes.forEach((no, k) => {
        const want = a.splitNext || a.tieNext[k]; // a note cut in pieces, or a tie written in the music
        if (!want) return;
        const b = log[i + 1];
        if (!b || Math.abs(b.abs - a.end) > 0.03) return;
        const match = b.notes.find((x) => x.midi === no.midi);
        if (!match) return;
        no.tie = no.tie === 't' || no.tie === 'm' ? 'm' : 'i';
        match.tie = match.tie === 'i' || match.tie === 'm' ? 'm' : 't';
      });
    }
  }

  // ---- lyrics: each syllable goes under the melody note that starts at its time (S first, then A, T, B) ----
  const lyricIds = new Map(); // place in song.lyrics -> id of the <syl>
  const at = new Map();
  for (const v of VOICES) for (const pc of pieceLog[v]) { if (pc.splitFrom) continue; const k = Math.round(pc.abs * TPQ); if (!at.has(k)) at.set(k, pc); }
  (song.lyrics || []).forEach((l, i) => {
    const k0 = Math.round(l.abs * TPQ);
    let pc = at.get(k0);
    for (let d = 1; !pc && d <= 3; d++) pc = at.get(k0 - d) || at.get(k0 + d); // the sheet puts notes on a grid
    if (!pc || !pc.node) return;
    const n = Math.max(1, l.verse);
    const list = (pc.node.verses = pc.node.verses || []);
    if (list.some((x) => x.n === n)) return; // one syllable for each verse on a note
    const id = `ly${i}`;
    list.push({ n, id, text: l.text, kind: l.kind });
    lyricIds.set(i, id);
  });

  // ---- accidentals (written per staff, per measure) ----
  for (const mt of trees) {
    const f = mt.m.key.fifths;
    const per = [new Map(), new Map()];
    const all = [[], []];
    for (const L of mt.layers) {
      const walk = (els) => { for (const e of els) { const nd = e.node; if (nd.t === 'note') all[STAFF_OF[L.v]].push({ nd, s: e.s }); else if (nd.t === 'chord') nd.notes.forEach((x) => all[STAFF_OF[L.v]].push({ nd: x, s: e.s })); else if (nd.t === 'tuplet') walk(flat(nd.kids)); else if (nd.t === 'beam') walk(nd.kids); } };
      walk(L.els || []);
    }
    all.forEach((list, si) => {
      list.sort((a, b) => a.s - b.s);
      for (const { nd } of list) {
        const pp = nd.pp; if (!pp) continue;
        const key = pp.letter + pp.oct;
        const state = per[si];
        const cur = state.has(key) ? state.get(key) : keyAlter(f, pp.letter);
        if (nd.tie === 't' || nd.tie === 'm') { state.set(key, pp.alter); nd.acc = ''; continue; } // the tie keeps the accidental
        if (cur !== pp.alter) { nd.acc = ACC[pp.alter] || ''; state.set(key, pp.alter); } else nd.acc = '';
      }
    });
  }

  // ---- write MEI ----
  const first = song.measures[0];
  const staffDefs = [];
  if (plan.hi) staffDefs.push(`<staffDef n="${plan.staffNo.hi}" lines="5" clef.shape="G" clef.line="2"/>`);
  if (plan.lo) staffDefs.push(`<staffDef n="${plan.staffNo.lo}" lines="5" clef.shape="F" clef.line="4"/>`);
  const grp = plan.count === 2 ? '<staffGrp symbol="brace" bar.thru="true">' : '<staffGrp>';
  const meterAttr = (ts) => `meter.count="${ts[0]}" meter.unit="${ts[1]}"` + (ts[0] === 4 && ts[1] === 4 ? ' meter.sym="common"' : ts[0] === 2 && ts[1] === 2 ? ' meter.sym="cut"' : '');
  let out = `<?xml version="1.0" encoding="UTF-8"?>\n<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0"><meiHead><fileDesc><titleStmt><title>${esc(song.title || '')}</title></titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score>`;
  out += `<scoreDef ${meterAttr(first.ts)} key.sig="${keySig(first.key.fifths)}">${grp}${staffDefs.join('')}</staffGrp></scoreDef><section>`;
  let prev = first;
  const byMeasure = [];
  let shown = 0; // the measure number printed on the sheet (a split measure keeps one number)
  for (const mt of trees) {
    const m = mt.m;
    if (m.index > 0) {
      const tsChanged = m.ts[0] !== prev.ts[0] || m.ts[1] !== prev.ts[1], kChanged = m.key.fifths !== prev.key.fifths;
      if (tsChanged || kChanged) out += `<scoreDef${tsChanged ? ' ' + meterAttr(m.ts) : ''}${kChanged ? ` key.sig="${keySig(m.key.fifths)}"` : ''}/>`;
    }
    prev = m;
    if (!mt.pickup && !m.cont) shown++;
    const num = mt.pickup ? 0 : shown;
    const short = Math.abs(m.len - tsLen(m.ts)) > 0.02; // a pickup, or a part of a measure split over two lines
    const nextM = song.measures[m.index + 1];
    const joined = m.partial && !m.cont && nextM && nextM.cont && !nextM.keepBar; // the first part of a split measure at a line end: no barline before the second part
    out += `<measure n="${num}" xml:id="m${m.index}"${short ? ' metcon="false"' : ''}${joined ? ' right="invis"' : ''}>`;
    for (const part of ['hi', 'lo']) {
      if (!plan[part]) continue;
      const si = part === 'hi' ? 0 : 1;
      out += `<staff n="${plan.staffNo[part]}">`;
      let ln = 0;
      const staffHasNotes = mt.layers.some((x) => STAFF_OF[x.v] === si && x.has);
      for (const L of mt.layers) {
        if (STAFF_OF[L.v] !== si) continue;
        // A silent voice needs no line when the other voice of this staff has notes (for example a piano left hand read as "B" only).
        // When the whole staff is silent, the first voice shows one rest.
        if (!L.has && (staffHasNotes || ln > 0)) continue;
        ln++;
        out += `<layer n="${ln}">${(L.els || []).map((e) => ser(e.node)).join('')}</layer>`;
      }
      out += '</staff>';
    }
    out += '</measure>';
  }
  out += '</section></score></mdiv></body></music></mei>';

  const notes = noteList;
  for (const n of notes) (byMeasure[n.m] = byMeasure[n.m] || []).push(n);
  const startOf = new Map(); // id -> { beat, m }
  for (const n of notes) startOf.set(n.id, { beat: n.abs, m: n.m });
  for (const r of restList) startOf.set(r.id, { beat: r.abs, m: r.m });
  return { mei: out, notes, rests: restList, byMeasure, startOf, lyricIds };
}

const flat = (kids) => kids;

function beamKids(kids, unit) {
  // inside a triplet: beam notes that are eighths or shorter
  const run = kids.filter((k) => k.note && k.notated < 48);
  if (run.length >= 2 && run.length === kids.length) return [{ node: { t: 'beam', kids }, s: kids[0].s, e: kids[kids.length - 1].e, note: false }];
  return kids;
}

function beamTop(els, unit) {
  const out = [];
  let grp = [], win = -1;
  const flush = () => { if (grp.length >= 2) out.push({ node: { t: 'beam', kids: grp }, s: grp[0].s, e: grp[grp.length - 1].e, note: false }); else out.push(...grp); grp = []; win = -1; };
  for (const e of els) {
    const can = e.note && e.notated < 48;
    if (!can) { flush(); out.push(e); continue; }
    const w = Math.floor(e.s / unit);
    if (grp.length && w !== win) flush();
    win = w; grp.push(e);
  }
  flush();
  return out;
}

function ser(nd) {
  if (!nd) return '';
  switch (nd.t) {
    case 'mrest': return `<mRest xml:id="${nd.id}"/>`;
    case 'rest': return `<rest xml:id="${nd.id}" dur="${nd.dur}"${nd.dots ? ` dots="${nd.dots}"` : ''}/>`;
    case 'note': return noteXml(nd);
    case 'chord': return `<chord xml:id="${nd.id}" dur="${nd.dur}"${nd.dots ? ` dots="${nd.dots}"` : ''} stem.dir="${nd.stem}">${nd.notes.map((x) => noteXml(x, true)).join('')}${versesXml(nd.verses)}</chord>`;
    case 'beam': return `<beam>${nd.kids.map((k) => ser(k.node)).join('')}</beam>`;
    case 'tuplet': return `<tuplet num="${nd.num}" numbase="${nd.numbase}" bracket.visible="false" num.visible="true">${nd.kids.map((k) => ser(k.node)).join('')}</tuplet>`;
    default: return '';
  }
}

function noteXml(n, inChord = false) {
  const p = n.pp;
  let a = `xml:id="${n.id}" pname="${p.letter.toLowerCase()}" oct="${p.oct}"`;
  if (!inChord) a += ` dur="${n.dur}"${n.dots ? ` dots="${n.dots}"` : ''} stem.dir="${n.stem}"`;
  if (n.acc) a += ` accid="${n.acc}"`;
  if (n.tie) a += ` tie="${n.tie}"`;
  const v = inChord ? '' : versesXml(n.verses);
  return v ? `<note ${a}>${v}</note>` : `<note ${a}/>`;
}

const WORDPOS = { b: 'i', m: 'm', e: 't' };
/** Lyric syllables under a note. b and m get a dash to the next syllable. */
function versesXml(list) {
  if (!list || !list.length) return '';
  return [...list].sort((a, b) => a.n - b.n).map((x) => {
    const wp = WORDPOS[x.kind];
    return `<verse n="${x.n}"><syl xml:id="${x.id}"${wp ? ` wordpos="${wp}"` : ''}${x.kind === 'b' || x.kind === 'm' ? ' con="d"' : ''}>${esc(x.text)}</syl></verse>`;
  }).join('');
}

/** Notes that sound at a beat (as the sheet shows them). Used to colour them while the music plays. */
export function activeAt(info, measureIndex, beat) {
  const list = info.byMeasure[measureIndex] || [];
  const out = [];
  for (const n of list) if (beat >= n.abs - 1e-6 && beat < n.abs + n.dur - 1e-6) out.push(n);
  return out;
}
