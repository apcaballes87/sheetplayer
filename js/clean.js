// clean.js - draws the clean sheet with Verovio, colours the notes that play, and finds the note you tap.
import { engrave, activeAt } from './engrave.js';
import { verseLine, lyricAt } from './score.js';

export const CLEAN_BASE = 950; // page width at zoom 1 (about 3 measures in a line)
const NS = 'http://www.w3.org/2000/svg';

let tkPromise = null;
function toolkit() {
  if (!tkPromise) {
    tkPromise = (async () => {
      const v = await import('../vendor/verovio.js');
      return new v.VerovioToolkit(await v.createVerovioModule());
    })();
    tkPromise.catch(() => { tkPromise = null; }); // try again next time
  }
  return tkPromise;
}

export class CleanView {
  constructor(host) {
    this.host = host; this.info = null; this.song = null;
    this.noteEl = new Map(); this.measEl = new Map();
    this.active = new Set(); this.curM = -1; this.startM = -1;
    this.voices = {};
    this.sylEl = new Map(); this.verse = 1; this.line = []; this.lyrIdx = -1;
    this.hl = this._rect('mhl'); this.st = this._rect('mstart');
  }
  _rect(cls) { const r = document.createElementNS(NS, 'rect'); r.setAttribute('class', cls); r.setAttribute('rx', '40'); return r; }

  /** Draws the song. Returns false when there is nothing to draw. zoom 1 = about 3 measures in a line. */
  async render(song, zoom = 1, showWarn = true) {
    if (this.song !== song) { this.song = song; this.info = engrave(song); }
    if (!this.info) return false;
    const tk = await toolkit();
    tk.setOptions({
      pageWidth: Math.max(380, Math.round(CLEAN_BASE / Math.max(0.5, zoom))), pageHeight: 60000, adjustPageHeight: true, scale: 40, breaks: 'auto',
      header: 'none', footer: 'none', svgViewBox: true, pageMarginLeft: 20, pageMarginRight: 20, pageMarginTop: 30, pageMarginBottom: 30, mnumInterval: 0,
      lyricSize: 4, lyricWordSpace: 2.5, // readable words with a clear space between them
    });
    if (!tk.loadData(this.info.mei)) throw new Error('The sheet could not be drawn.');
    let html = '';
    for (let p = 1; p <= tk.getPageCount(); p++) html += tk.renderToSVG(p);
    this.host.innerHTML = html;
    this.noteEl.clear(); this.measEl.clear(); this.active.clear();
    for (const el of this.host.querySelectorAll('g.note')) this.noteEl.set(el.id, el);
    for (const el of this.host.querySelectorAll('g.measure')) this.measEl.set(el.id, el);
    for (const n of this.info.notes) { const el = this.noteEl.get(n.id); if (el) { el.classList.add('v' + n.v); el.dataset.v = n.v; } }
    this.sylEl.clear();
    for (const [i, id] of this.info.lyricIds || []) { const el = this.host.querySelector(`[id="${id}"]`); if (el) this.sylEl.set(i, el); }
    this.lyrIdx = -1; this.setVerse(this.verse);
    if (showWarn) for (const m of song.measures) if (m.warn.some((w) => w !== 'no box')) this._mark(m.index, 'mwarn');
    const cm = this.curM, sm = this.startM; this.curM = this.startM = -1;
    this.setStart(sm); this.setMeasure(cm); this.setVoices(this.voices);
    return true;
  }

  _mark(mi, cls) {
    const el = this.measEl.get('m' + mi); if (!el) return null;
    const r = this._rect(cls);
    el.insertBefore(r, el.firstChild); this._fit(r, el);
    return r;
  }
  _fit(r, el) {
    const keep = r.parentNode; if (keep) r.remove();
    let b; try { b = el.getBBox(); } catch { b = null; }
    if (keep) el.insertBefore(r, el.firstChild);
    if (!b) return;
    r.setAttribute('x', b.x); r.setAttribute('y', b.y); r.setAttribute('width', b.width); r.setAttribute('height', b.height);
  }
  _place(r, mi) {
    const el = this.measEl.get('m' + mi);
    if (!el) { r.remove(); return; }
    if (r.parentNode !== el) { el.insertBefore(r, el.firstChild); }
    this._fit(r, el);
  }

  /** The measure that plays now (blue box). */
  setMeasure(mi) { this.curM = mi; if (mi < 0) this.hl.remove(); else this._place(this.hl, mi); }
  /** The measure or note where play starts (red dashed box). */
  setStart(mi) { this.startM = mi; if (mi < 0) this.st.remove(); else this._place(this.st, mi); }
  get currentRect() { return this.hl.isConnected ? this.hl : null; }

  /** Colour the notes that sound at this beat. */
  paint(mi, beat) {
    if (!this.info) return;
    const now = new Set(activeAt(this.info, mi, beat).filter((n) => this.voices[n.v] !== false).map((n) => n.id));
    for (const id of this.active) if (!now.has(id)) { const el = this.noteEl.get(id); el && el.classList.remove('playing'); }
    for (const id of now) if (!this.active.has(id)) { const el = this.noteEl.get(id); el && el.classList.add('playing'); }
    this.active = now;
  }
  clearPaint() { for (const id of this.active) { const el = this.noteEl.get(id); el && el.classList.remove('playing'); } this.active = new Set(); }

  /** The verse that is sung: its words are dark, the other verses are grey. */
  setVerse(v) {
    this.verse = v;
    if (!this.song) return;
    this.clearLyrics();
    this.line = verseLine(this.song, v);
    const mine = new Set(this.line.map((l) => l.i));
    for (const [i, el] of this.sylEl) el.classList.toggle('lyr-off', !mine.has(i));
  }

  /** Karaoke: the syllable that is sung now is lit, the sung ones change colour. Returns the lyric now (or null). */
  paintLyrics(beat) {
    if (!this.line.length) return null;
    let k = lyricAt(this.line, beat);
    if (k >= 0 && beat >= this.line[k].end - 1e-6) k = -1;
    const prevK = this.lyrIdx;
    if (k !== prevK) {
      const el = (j) => (j >= 0 && this.line[j] ? this.sylEl.get(this.line[j].i) : null);
      el(prevK) && el(prevK).classList.remove('lyr-now');
      const done = k >= 0 ? k : lyricAt(this.line, beat) + 1; // everything before this place is sung
      const from = Math.max(0, Math.min(this._done ?? 0, done)), to = Math.max(this._done ?? 0, done);
      for (let j = from; j < to; j++) { const e = el(j); e && e.classList.toggle('lyr-done', j < done); }
      this._done = done;
      el(k) && el(k).classList.add('lyr-now');
      this.lyrIdx = k;
    }
    return k >= 0 ? this.line[k] : null;
  }
  clearLyrics() {
    for (const el of this.sylEl.values()) el.classList.remove('lyr-now', 'lyr-done');
    this.lyrIdx = -1; this._done = 0;
  }
  /** The screen position of a lyric syllable (to scroll it into view), or null. */
  lyricEl(i) { return this.sylEl.get(i) || null; }

  /** Dim the notes of voices that are switched off. voices = {S:true,...} */
  setVoices(voices) {
    this.voices = voices;
    for (const el of this.noteEl.values()) el.classList.toggle('muted', voices[el.dataset.v] === false);
  }

  /** Mark the note(s) where play starts (red). */
  markStartNotes(mi, beat) {
    for (const el of this.host.querySelectorAll('.startnote')) el.classList.remove('startnote');
    if (mi < 0 || !this.info) return;
    for (const n of this.info.byMeasure[mi] || []) if (Math.abs(n.abs - beat) < 1e-6) { const el = this.noteEl.get(n.id); el && el.classList.add('startnote'); }
  }

  /** Which beat does a tap start? Returns {beat, mi} or null. x, y = screen position of the tap. */
  hit(target, x, y) {
    if (!this.info) return null;
    const direct = target && target.closest && target.closest('g.note, g.rest');
    if (direct) {
      const s = this.info.startOf.get(direct.id);
      if (s) return { beat: s.beat, mi: s.m };
    }
    // find the measure under the tap, or the closest one
    let mi = -1;
    const mg = target && target.closest && target.closest('g.measure');
    if (mg) mi = Number(mg.id.slice(1));
    else {
      let bd = 48;
      for (const [id, el] of this.measEl) {
        const r = el.getBoundingClientRect();
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0, dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = Math.hypot(dx, dy);
        if (d < bd) { bd = d; mi = Number(id.slice(1)); }
      }
    }
    const m = this.song.measures[mi];
    if (!m) return null;
    // inside the measure: start at the note column that is closest to the tap (left to right)
    const cand = [...(this.info.byMeasure[mi] || []), ...this.info.rests.filter((r) => r.m === mi)];
    let best = null, bd = Infinity;
    for (const c of cand) {
      const el = this.noteEl.get(c.id) || document.getElementById(c.id);
      if (!el) continue;
      const r = el.getBoundingClientRect(); const d = Math.abs((r.left + r.right) / 2 - x);
      if (d < bd) { bd = d; best = c; }
    }
    return { beat: best ? best.abs : m.startBeat, mi };
  }
}
