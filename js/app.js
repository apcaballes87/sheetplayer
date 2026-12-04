// app.js - the screens. Library, scan, and the player with tap-to-start.
import { oldWebView } from './polyfills.js';
import { INSTRUMENTS, REVERBS, SoundEngine } from './synth.js';
import { buildSong, hitTest, measureAtBeat, keyName, VOICES, verseLine, lyricAt, versesStartBeat } from './score.js';
import { Player } from './player.js';
import * as store from './store.js';
import { scanPages, prepareImage, MODELS, DEFAULT_MODEL, MODEL_VERSION } from './ai.js';
import { readPage, warmReader } from './reader.js';
import { APP_VERSION } from './version.js';
import { CleanView } from './clean.js';
import * as pwa from './pwa.js';
import { encodeSong, decodeSong, codeFromText, idFor } from './share.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---------- settings ----------
const DEF = { reader: 'homr', apiKey: '', model: DEFAULT_MODEL, instrument: 'organ', perVoice: false, voiceInstr: { S: 'organ', A: 'organ', T: 'organ', B: 'organ' },
  reverb: 'church', tapPlays: true, showWarn: true, keepAwake: true, metronome: false, allVerses: true, panelMin: true, theme: 'modern' };
let settings = { ...DEF };
try { settings = { ...DEF, ...JSON.parse(localStorage.getItem('sp.settings') || '{}') }; } catch { /* use defaults */ }
const saveSettings = () => { try { localStorage.setItem('sp.settings', JSON.stringify(settings)); } catch { /* storage full or blocked */ } };
if ((settings.modelVer || 1) < MODEL_VERSION) { settings.model = DEFAULT_MODEL; settings.modelVer = MODEL_VERSION; } // move old saved choice to the new default once
// v0.9.0: the player opens with the small panel. Do this one time, also for phones that saved the big panel before.
if ((settings.uiVer || 0) < 1) { settings.panelMin = true; settings.uiVer = 1; saveSettings(); }

// ---------- look: modern (default) or vintage music box. index.html turns on the saved look before the first paint. ----------
const THEME_COLOR = { modern: '#14161a', vintage: '#24160f' };
function applyTheme(t) {
  t = t === 'vintage' ? 'vintage' : 'modern';
  document.documentElement.dataset.theme = t;
  for (const k of Object.keys(THEME_COLOR)) { const l = document.getElementById('theme-' + k); if (l) l.media = k === t ? 'all' : 'not all'; }
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = THEME_COLOR[t];
}
applyTheme(settings.theme);

// ---------- state ----------
const engine = new SoundEngine();
let player = null;
let cur = null; // {rec, song, urls}
let speedPct = 100, transpose = 0, zoom = 1;
let wakeLock = null;
let lastMi = -1, startMi = 0, startBeat = 0;
let view = 'clean'; // 'clean' = the sheet we draw from the AI notes, 'photo' = the scan
let clean = null;
let verse = 1, lyrLine = []; // the verse that is sung, and its words in time order

// ---------- small helpers ----------
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), ms);
}
function ask({ title, text = '', input = null, ok = 'OK', danger = false }) {
  return new Promise((res) => {
    const d = $('#dlg-ask'); $('#ask-title').textContent = title; $('#ask-text').textContent = text;
    const inp = $('#ask-input'); inp.hidden = input == null; if (input != null) inp.value = input;
    $('#ask-ok').textContent = ok; $('#ask-ok').classList.toggle('danger', danger);
    d.onclose = () => res(d.returnValue === 'ok' ? (input == null ? true : inp.value.trim()) : null);
    d.showModal();
  });
}
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- navigation ----------
function go(screen) { document.body.dataset.screen = screen; }
function nav(screen) { history.pushState({ screen }, ''); go(screen); }
window.addEventListener('popstate', (e) => {
  const s = (e.state && e.state.screen) || 'library';
  if (document.body.dataset.screen === 'player' && s !== 'player') leavePlayer();
  go(s);
  if (s === 'library') renderLibrary();
});
$$('.back').forEach((b) => b.addEventListener('click', () => history.back()));
history.replaceState({ screen: 'library' }, '');

// ---------- sound engine ----------
function setEngineStatus(text, cls = '') { const e = $('#engine-status'); e.textContent = text; e.className = 'engine-status ' + cls; }
const enginePromise = engine.init((p) => setEngineStatus(`Loading sounds... ${Math.round(p * 100)}%`)).then(() => {
  player = new Player(engine.synth, () => engine.now());
  player.onEnd = () => {
    // "All verses": the next verse starts by itself, from the first measure with words (not the introduction)
    if (cur && settings.allVerses && verse < cur.song.verses) { setVerse(verse + 1); startPlay(versesStartBeat(cur.song)); return; }
    updatePlay(); releaseWake(); pwa.silentOff();
  };
  player.clicker = metroClick;
  player.setMetronome(settings.metronome);
  engine.setReverb(settings.reverb);
  applyInstruments();
  syncPlayer(); // a song opened while the sounds were loading (for example from a link) goes into the player now
  setEngineStatus('', 'ok');
  setTimeout(() => pwa.warmOffline(), 3000); // save the big files for offline use
}).catch((e) => { console.error(e); setEngineStatus('Sounds did not load: ' + e.message, 'err'); });

// gives the open song and its settings to the player
function syncPlayer() {
  if (!player || !cur) return;
  const pr = cur.rec.prefs || {};
  player.load(cur.song); player.setSpeed(speedPct / 100); player.setTranspose(transpose);
  for (const v of VOICES) { const on = !(pr.voices && pr.voices[v] === false); player.voices[v] = on; setVoiceUI(v, on); }
  player.setStart(startBeat);
}
function progOf(id) { return (INSTRUMENTS.find((i) => i.id === id) || INSTRUMENTS[0]).program; }
function applyInstruments() {
  if (!engine.ready) return;
  for (const v of VOICES) engine.setProgram(v, progOf(settings.perVoice ? settings.voiceInstr[v] : settings.instrument));
  $('#instr-name').textContent = settings.perVoice ? 'Mixed instruments' : INSTRUMENTS.find((i) => i.id === settings.instrument).name;
}

// ---------- library ----------
async function renderLibrary() {
  const songs = await store.listSongs();
  const box = $('#songlist'); box.textContent = '';
  for (const s of songs) {
    const row = document.createElement('div'); row.className = 'song';
    const open = document.createElement('button'); open.className = 'song-open';
    const pages = (s.pages || []).length, read = (s.results || []).filter(Boolean);
    const measures = read.reduce((n, r) => n + (r.measures || []).length, 0);
    const job = jobs.get(s.id), left = unread(s).length;
    let meta = `${pages ? `${pages} page${pages > 1 ? 's' : ''}, ` : 'Sent to you, '}${measures} measures, ${fmtDate(s.updated)}`;
    if (job) meta = `Reading page ${job.page + 1} of ${job.total}`;
    else if (left) meta = `${left} page${left > 1 ? 's' : ''} not read yet. Open it to read ${left > 1 ? 'them' : 'it'}.`;
    open.innerHTML = '<b></b><span></span>';
    $('b', open).textContent = s.name; $('span', open).textContent = meta;
    if (job) open.classList.add('busy');
    open.addEventListener('click', () => openSong(s.id));
    const del = document.createElement('button'); del.className = 'song-del'; del.innerHTML = '&#10005;';
    del.setAttribute('aria-label', 'Delete ' + s.name);
    del.addEventListener('click', () => deleteSong(s));
    row.append(open, del); box.append(row);
  }
  $('#empty-hint').hidden = songs.length > 0;
  $('#btn-demo').hidden = songs.some((s) => s.id === 'demo');
}
async function deleteSong(s) {
  const ok = await ask({ title: 'Delete this music?', text: s.name + '. This cannot be undone.', ok: 'Delete', danger: true });
  if (!ok) return;
  const job = jobs.get(s.id); if (job) job.ctl.abort();
  await store.deleteSong(s.id);
  if (cur && cur.rec.id === s.id) cur = null;
  toast('Deleted');
  renderLibrary();
}

async function loadDemo() {
  try {
    const demo = await (await fetch('./demo/demo.json')).json();
    const pages = [];
    for (const f of demo.images) { const b = await (await fetch('./demo/' + f)).blob(); pages.push({ blob: b, w: 0, h: 0 }); }
    await store.putSong({ id: 'demo', name: demo.title, created: Date.now(), updated: Date.now(), pages, results: demo.results, prefs: {}, demo: true });
    await openSong('demo');
  } catch (e) { toast('Demo did not load: ' + e.message); }
}

// ---------- player screen ----------
async function openSong(id) {
  const rec = await store.getSong(id);
  if (!rec) return;
  if (!readCount(rec)) { // no page is ready yet: show the reading dial
    watchId = id; $('#btn-repick').hidden = true; $('#btn-cancel-scan').hidden = false;
    nav('scan'); setBusyText('');
    if (jobs.has(id)) showDial(jobs.get(id)); else runJob(rec);
    return;
  }
  if (cur) cur.urls.forEach((u) => URL.revokeObjectURL(u));
  const pages = rec.pages || [];
  const song = buildSong(rec.results, { noBox: !pages.length });
  cur = { rec, song, urls: pages.map((p) => URL.createObjectURL(p.blob)), hasPhoto: pages.length > 0 };
  const pr = rec.prefs || {};
  speedPct = pr.speed || 100; transpose = pr.transpose || 0;
  zoom = pr.zoom || 1;
  view = pr.view === 'photo' && cur.hasPhoto ? 'photo' : 'clean';
  $('#btn-view').hidden = !cur.hasPhoto; // a song that was sent to you has no photo
  $('#song-title').textContent = rec.name;
  renderPages();
  $('#clean').textContent = '';
  clean = new CleanView($('#clean'));
  lastMi = -1; startMi = 0; startBeat = 0;
  verse = Math.min(Math.max(1, pr.verse || 1), Math.max(1, song.verses));
  setupVerses();
  for (const v of VOICES) setVoiceUI(v, !(pr.voices && pr.voices[v] === false));
  syncPlayer();
  markStart(0);
  clean.setVoices({ ...(player ? player.voices : {}), ...(pr.voices || {}) });
  updateControls();
  nav('player');
  $('#sheet').scrollTop = 0;
  updateBgRead();
  await showView(view, true); // the sheet must be on the screen before we draw it
  if (song.warnings.length > Math.max(2, song.measures.length * 0.3)) toast('The reader was not sure about many measures. Check the orange boxes.', 4500);
  if (unread(rec).length && !jobs.has(id)) runJob(rec); // pages that are not read yet: read them now
}

/** A new page was read: the song gets longer. The music goes on playing and the sheet stays where it is. */
async function refreshSong() {
  if (!cur) return;
  const rec = cur.rec, pages = rec.pages || [];
  cur.urls.forEach((u) => URL.revokeObjectURL(u));
  cur.urls = pages.map((p) => URL.createObjectURL(p.blob));
  cur.hasPhoto = pages.length > 0;
  cur.song = buildSong(rec.results, { noBox: !pages.length });
  $('#song-title').textContent = rec.name;
  renderPages();
  if (player) player.replaceSong(cur.song);
  markStart(startMi, startBeat);
  if (lastMi >= 0) moveMarker('mk-now', lastMi);
  setupVerses(); updateControls(); updateBgRead();
  if (view === 'clean') await drawClean(true);
}

function renderPages() {
  const wrap = $('#pages'); wrap.textContent = '';
  wrap.style.setProperty('--zoom', zoom); $('#screen-player').style.setProperty('--zoom', zoom);
  cur.urls.forEach((u, i) => {
    const p = document.createElement('div'); p.className = 'page'; p.dataset.i = i;
    const img = document.createElement('img'); img.src = u; img.alt = 'Page ' + (i + 1);
    const ov = document.createElement('div'); ov.className = 'ov';
    p.append(img, ov); wrap.append(p);
  });
  if (settings.showWarn) {
    for (const m of cur.song.measures) if (m.box && m.warn.some((w) => w !== 'no box')) { const ov = pageOv(m.page); if (!ov) continue; const b = boxEl('warnbox', m); b.title = m.warn.join(', '); ov.append(b); }
  }
  for (const c of ['mk-now', 'mk-start', 'mk-lyr']) { const b = boxEl(c, cur.song.measures[0]); b.id = c; b.hidden = true; const ov = pageOv(0); if (ov) ov.append(b); }
}
const pageOv = (i) => $(`.page[data-i="${i}"] .ov`);
function boxEl(cls, m) {
  const b = document.createElement('div'); b.className = 'box ' + cls;
  if (m && m.box) place(b, m);
  return b;
}
function place(el, m) {
  const [y0, x0, y1, x1] = m.box;
  Object.assign(el.style, { left: x0 / 10 + '%', top: y0 / 10 + '%', width: (x1 - x0) / 10 + '%', height: (y1 - y0) / 10 + '%' });
}
function moveMarker(id, mi) {
  const m = cur.song.measures[mi]; const el = $('#' + id);
  if (!el) return;
  if (!m || !m.box) { el.hidden = true; return; }
  const ov = pageOv(m.page); if (!ov) { el.hidden = true; return; }
  if (el.parentNode !== ov) ov.append(el);
  place(el, m); el.hidden = false;
}
function markStart(mi, beat) {
  startMi = mi; moveMarker('mk-start', mi);
  if (clean) { clean.setStart(mi); clean.markStartNotes(mi, beat == null ? (cur ? cur.song.measures[mi].startBeat : 0) : beat); }
}

// ---------- the two views: clean sheet and photo ----------
async function drawClean(keepTop = false) {
  const sh = $('#sheet'), ratio = sh.scrollHeight ? sh.scrollTop / sh.scrollHeight : 0, top = sh.scrollTop;
  const box = $('#clean');
  if (!box.firstChild) box.innerHTML = '<p class="msg">Drawing the sheet...</p>';
  const ok = await clean.render(cur.song, zoom, settings.showWarn);
  sh.scrollTop = keepTop ? top : ratio * sh.scrollHeight; // a new page adds music at the end: stay where you are
  return ok;
}
async function showView(v, quiet = false) {
  if (!cur) return;
  if (v === 'photo' && !cur.hasPhoto) v = 'clean';
  view = v;
  const sh = $('#sheet'); sh.dataset.view = v;
  if (v === 'clean') {
    try {
      if (!(await drawClean())) throw new Error('The AI found no notes to draw.');
    } catch (e) {
      console.error('clean sheet failed', e);
      if (cur.hasPhoto) { view = 'photo'; sh.dataset.view = 'photo'; }
      toast('The clean sheet did not work.' + (cur.hasPhoto ? ' Showing the photo instead. ' : ' ') + (e && e.message ? e.message : ''), 5000);
    }
  }
  const b = $('#btn-view');
  b.textContent = view === 'clean' ? 'Photo' : 'Sheet';
  b.setAttribute('aria-label', view === 'clean' ? 'Show the photo' : 'Show the clean sheet');
  if (!quiet) persistPrefs();
  if (lastMi >= 0) { if (view === 'clean') clean.setMeasure(lastMi); }
}
$('#btn-view').addEventListener('click', () => showView(view === 'clean' ? 'photo' : 'clean'));


// tap on the music = start playing there
$('#pages').addEventListener('click', async (e) => {
  const pg = e.target.closest('.page'); if (!pg || !cur) return;
  const r = pg.getBoundingClientRect();
  const nx = ((e.clientX - r.left) / r.width) * 1000, ny = ((e.clientY - r.top) / r.height) * 1000;
  const mi = hitTest(cur.song, Number(pg.dataset.i), nx, ny);
  if (mi < 0) return;
  const beat = cur.song.measures[mi].startBeat;
  startBeat = beat; markStart(mi, beat);
  if (player) player.setStart(beat);
  moveMarker('mk-now', mi); lastMi = mi;
  if (settings.tapPlays) await startPlay(beat); else toast(`Start set at measure ${mi + 1}`);
});

// tap on the clean sheet = start at the note you tap
$('#clean').addEventListener('click', async (e) => {
  if (!cur || !clean || view !== 'clean') return;
  const h = clean.hit(e.target, e.clientX, e.clientY);
  if (!h) return;
  startBeat = h.beat; markStart(h.mi, h.beat);
  if (player) player.setStart(h.beat);
  clean.setMeasure(h.mi); lastMi = h.mi;
  clean.clearPaint(); clean.paint(h.mi, h.beat);
  moveMarker('mk-now', h.mi);
  if (settings.tapPlays) await startPlay(h.beat); else toast(`Start set at measure ${h.mi + 1}`);
});

async function startPlay(beat) {
  pwa.silentOn(); // first line on purpose: it must run inside the tap (iPhone)
  if (!engine.ready) { toast('The sounds are still loading. Wait a moment.'); return; }
  if (!(await pwa.resumeWithWatchdog(engine))) { pwa.silentOff(); noSoundHelp(beat); return; }
  applyInstruments();
  player.playFrom(beat);
  updatePlay(); requestWake(); mediaOn();
}
async function noSoundHelp(beat) {
  const again = await ask({ title: 'The sound did not start', ok: 'Try again', text: pwa.isIOS
    ? 'Close the app: swipe it up from the bottom of the screen. Then open it again. Also check that the volume is up and the silent switch is off. If there is still no sound, open the link in Safari instead of the Home Screen icon.'
    : 'Check that the volume is up. Close the app and open it again.' });
  if (again) startPlay(beat);
}
// the lock screen shows the song name and a play/pause button
function mediaOn() {
  try {
    if (!('mediaSession' in navigator) || !cur) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: cur.rec.name, artist: 'Sheet Player' });
    navigator.mediaSession.setActionHandler('play', () => { if (player && !player.playing) startPlay(player.pos); });
    navigator.mediaSession.setActionHandler('pause', () => { if (player && player.playing) { player.pause(); updatePlay(); releaseWake(); pwa.silentOff(); } });
  } catch { /* not supported */ }
}
async function requestWake() { try { if (settings.keepAwake && navigator.wakeLock && !wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed */ } }
function releaseWake() { try { wakeLock && wakeLock.release(); } catch { /* ignore */ } wakeLock = null; }
function updatePlay() { document.body.classList.toggle('playing', !!(player && player.playing)); const b = $('#btn-play'); b.innerHTML = player && player.playing ? '&#10074;&#10074;' : '&#9654;'; b.setAttribute('aria-label', player && player.playing ? 'Pause' : 'Play'); }
function leavePlayer() { if (player && player.playing) { player.pause(); updatePlay(); } releaseWake(); pwa.silentOff(); }

$('#btn-play').addEventListener('click', async () => {
  if (!cur) return;
  if (!player) { toast('The sounds are still loading. Wait a moment.'); return; }
  if (player.playing) { player.pause(); updatePlay(); releaseWake(); pwa.silentOff(); } else await startPlay(player.pos);
});
$('#btn-restart').addEventListener('click', async () => {
  if (!player || !cur) return;
  const beat = startBeat;
  if (clean) { clean.clearPaint(); clean.clearLyrics(); clean.setMeasure(startMi); }
  if (player.playing) await startPlay(beat); else { player.pos = beat; moveMarker('mk-now', startMi); lastMi = startMi; if (clean) clean.paint(startMi, beat); }
});

// follow the music while it plays
function frame() {
  tickProgress();
  if (cur && player && document.body.dataset.screen === 'player') {
    const beat = player.getBeat();
    const mi = measureAtBeat(cur.song, beat);
    if (player.playing && mi >= 0) {
      if (view === 'clean') {
        if (mi !== lastMi) { lastMi = mi; clean.setMeasure(mi); moveMarker('mk-now', mi); const r = clean.currentRect; r && keepInView(r); }
        clean.paint(mi, beat);
        clean.paintLyrics(beat);
      } else {
        if (mi !== lastMi) { lastMi = mi; moveMarker('mk-now', mi); keepInView($('#mk-now')); }
        photoLyric(beat);
      }
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
function keepInView(el) {
  const sh = $('#sheet'), s = sh.getBoundingClientRect(), r = el.getBoundingClientRect();
  if (r.top < s.top + 20 || r.bottom > s.bottom - 20) sh.scrollTo({ top: sh.scrollTop + (r.top - s.top) - s.height * 0.25, behavior: 'smooth' });
  if (r.left < s.left || r.right > s.right) sh.scrollTo({ left: sh.scrollLeft + (r.left - s.left) - 20, behavior: 'smooth' });
}

// ---------- controls: voices, speed, key, zoom ----------
function setVoiceUI(v, on) { $(`.vchip[data-v="${v}"]`).classList.toggle('on', on); }
function voiceChanged() { if (clean && player) clean.setVoices({ ...player.voices }); if (cur) { cur.rec.prefs = { ...(cur.rec.prefs || {}), voices: { ...player.voices } }; persistPrefs(); } }
$$('.vchip').forEach((b) => {
  let timer = null, held = false;
  b.addEventListener('pointerdown', () => { held = false; timer = setTimeout(() => { held = true; soloVoice(b.dataset.v); }, 450); });
  const end = () => clearTimeout(timer);
  b.addEventListener('pointerup', end); b.addEventListener('pointerleave', end); b.addEventListener('pointercancel', end);
  b.addEventListener('click', () => {
    if (held || !player) { held = false; return; }
    const v = b.dataset.v, on = !player.voices[v]; player.setVoice(v, on); setVoiceUI(v, on); voiceChanged();
  });
});
function soloVoice(v) {
  if (!player) return;
  const onlyThis = VOICES.every((x) => player.voices[x] === (x === v));
  for (const x of VOICES) { const on = onlyThis ? true : x === v; player.setVoice(x, on); setVoiceUI(x, on); }
  voiceChanged(); toast(onlyThis ? 'All voices on' : `Only ${({ S: 'soprano', A: 'alto', T: 'tenor', B: 'bass' })[v]}`);
}
$('#btn-allv').addEventListener('click', () => { if (!player) return; for (const x of VOICES) { player.setVoice(x, true); setVoiceUI(x, true); } voiceChanged(); });

function persistPrefs() {
  if (!cur) return;
  cur.rec.prefs = { ...(cur.rec.prefs || {}), speed: speedPct, transpose, zoom, view };
  clearTimeout(persistPrefs.h); persistPrefs.h = setTimeout(() => store.putSong(cur.rec), 600);
}
function updateControls() {
  $('#speed').value = speedPct;
  const bpm = Math.round(((cur && cur.song.tempo) || 72) * speedPct / 100);
  $('#bpm-val').textContent = `\u2669\u2009=\u2009${bpm}`;
  $('#pct-val').textContent = `${speedPct}%`;
  $('#speed-val').title = `${bpm} quarter notes each minute (${speedPct}% of ${(cur && cur.song.tempo) || 72})`;
  if (cur) {
    const k = cur.song.key, to = keyName(k.fifths, k.mode, transpose);
    $('#key-val').textContent = transpose === 0 ? to : `${to}  (${transpose > 0 ? '+' : ''}${transpose})`;
  }
}
// ---------- the control drawer: folded, only back, play and the voices stay ----------
function setFold(min, save = true) {
  settings.panelMin = min; if (save) saveSettings();
  $('#panel').classList.toggle('min', min);
  const b = $('#btn-fold'); b.setAttribute('aria-expanded', String(!min)); b.setAttribute('aria-label', min ? 'Show all controls' : 'Show fewer controls');
}
$('#btn-fold').addEventListener('click', () => setFold(!settings.panelMin));
setFold(!!settings.panelMin, false);

// ---------- lyrics (karaoke) ----------
function setupVerses() {
  const n = cur ? cur.song.verses : 0;
  $('#lyr-row').hidden = n === 0;
  const box = $('#verse-chips'); box.textContent = '';
  for (let v = 1; v <= n; v++) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'chip small vnum'; b.textContent = v; b.dataset.verse = v;
    b.setAttribute('aria-label', 'Verse ' + v);
    b.addEventListener('click', () => { setVerse(v); toast(`Verse ${v}`, 1200); });
    box.append(b);
  }
  $('#btn-allverses').hidden = n < 2;
  setVerse(verse, true);
}
function setVerse(v, quiet = false) {
  verse = v;
  lyrLine = cur ? verseLine(cur.song, v) : [];
  if (clean) clean.setVerse(v);
  $$('#verse-chips .vnum').forEach((b) => b.classList.toggle('on', Number(b.dataset.verse) === v));
  $('#btn-allverses').classList.toggle('on', !!settings.allVerses); $('#btn-allverses').setAttribute('aria-pressed', String(!!settings.allVerses));
  if (!quiet && cur) { cur.rec.prefs = { ...(cur.rec.prefs || {}), verse: v }; persistPrefs(); }
}
$('#btn-allverses').addEventListener('click', () => {
  settings.allVerses = !settings.allVerses; saveSettings(); setVerse(verse, true);
  toast(settings.allVerses ? 'All verses: the next verse starts by itself.' : 'Only the chosen verse.', 2200);
});
/** Photo view: a box on the syllable that is sung now. */
function photoLyric(beat) {
  const el = $('#mk-lyr'); if (!el) return;
  const k = lyricAt(lyrLine, beat), l = k >= 0 ? lyrLine[k] : null;
  if (!l || !l.box || beat >= l.end) { el.hidden = true; return; }
  const ov = pageOv(l.page); if (!ov) { el.hidden = true; return; }
  if (el.parentNode !== ov) ov.append(el);
  const [y0, x0, y1, x1] = l.box, pad = 4;
  Object.assign(el.style, { left: (x0 - pad) / 10 + '%', top: (y0 - pad) / 10 + '%', width: (x1 - x0 + 2 * pad) / 10 + '%', height: (y1 - y0 + 2 * pad) / 10 + '%' });
  el.hidden = false;
}

// ---------- metronome ----------
function metroClick(time, accent) {
  engine.click(time, accent);
  // the button lights up when the click sounds
  const lag = (time - engine.now() + (engine.ctx.outputLatency || engine.ctx.baseLatency || 0)) * 1000;
  setTimeout(() => {
    const b = $('#btn-metro'); b.classList.add('tick'); b.classList.toggle('acc', accent);
    clearTimeout(metroClick.h); metroClick.h = setTimeout(() => b.classList.remove('tick', 'acc'), 110);
  }, Math.max(0, lag));
}
function updateMetroUI() { const b = $('#btn-metro'); b.classList.toggle('on', settings.metronome); b.setAttribute('aria-pressed', String(settings.metronome)); }
$('#btn-metro').addEventListener('click', () => {
  settings.metronome = !settings.metronome; saveSettings(); updateMetroUI();
  if (player) player.setMetronome(settings.metronome);
  toast(settings.metronome ? 'Metronome on. It follows the speed.' : 'Metronome off', 1600);
});
updateMetroUI();

function setSpeed(p) { speedPct = Math.max(40, Math.min(150, p)); if (player) player.setSpeed(speedPct / 100); updateControls(); persistPrefs(); }
function setKey(t) { transpose = Math.max(-12, Math.min(12, t)); if (player) player.setTranspose(transpose); updateControls(); persistPrefs(); }
$('#speed').addEventListener('input', (e) => setSpeed(Number(e.target.value)));
$$('[data-speed]').forEach((b) => b.addEventListener('click', () => setSpeed(speedPct + Number(b.dataset.speed))));
$$('[data-key]').forEach((b) => b.addEventListener('click', () => setKey(transpose + Number(b.dataset.key))));
$('#btn-keyreset').addEventListener('click', () => setKey(0));
function setZoom(z) {
  zoom = Math.max(1, Math.min(view === 'clean' ? 2.5 : 3, Math.round(z * 100) / 100));
  $('#pages').style.setProperty('--zoom', zoom); persistPrefs();
  if (view === 'clean' && cur) { clearTimeout(setZoom.h); setZoom.h = setTimeout(() => drawClean().catch((e) => toast('Zoom failed: ' + e.message)), 120); }
}
$('#btn-zoom-in').addEventListener('click', () => setZoom(zoom + 0.25));
$('#btn-zoom-out').addEventListener('click', () => setZoom(zoom - 0.25));

// ---------- instrument dialog ----------
function buildInstrDialog() {
  const list = $('#instr-list'); list.textContent = '';
  for (const i of INSTRUMENTS) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = i.name; b.dataset.id = i.id;
    b.classList.toggle('sel', !settings.perVoice && settings.instrument === i.id);
    b.addEventListener('click', async () => {
      settings.instrument = i.id; settings.perVoice = false; saveSettings(); applyInstruments();
      $$('#instr-list button').forEach((x) => x.classList.toggle('sel', x.dataset.id === i.id)); $('#set-pervoice').checked = false; $('#pervoice').hidden = true;
      pwa.silentOn();
      if (engine.ready && (await pwa.resumeWithWatchdog(engine))) { const t = engine.now() + 0.05; engine.synth.noteOn(0, 60, 100, { time: t }); engine.synth.noteOff(0, 60, { time: t + 0.7 }); } // short test note
      setTimeout(() => { if (!(player && player.playing)) pwa.silentOff(); }, 1500);
    });
    list.append(b);
  }
  const pv = $('#pervoice'); pv.textContent = '';
  for (const v of VOICES) {
    const l = document.createElement('label'); l.textContent = { S: 'Soprano', A: 'Alto', T: 'Tenor', B: 'Bass' }[v];
    const s = document.createElement('select');
    for (const i of INSTRUMENTS) s.add(new Option(i.name, i.id));
    s.value = settings.voiceInstr[v];
    s.addEventListener('change', () => { settings.voiceInstr[v] = s.value; saveSettings(); applyInstruments(); });
    l.append(s); pv.append(l);
  }
  $('#set-pervoice').checked = settings.perVoice; pv.hidden = !settings.perVoice;
}
$('#btn-instr').addEventListener('click', () => { buildInstrDialog(); $('#dlg-instr').showModal(); });
$('#set-pervoice').addEventListener('change', (e) => {
  settings.perVoice = e.target.checked; $('#pervoice').hidden = !settings.perVoice;
  if (settings.perVoice) for (const v of VOICES) settings.voiceInstr[v] = settings.voiceInstr[v] || settings.instrument;
  $$('#instr-list button').forEach((x) => x.classList.toggle('sel', !settings.perVoice && x.dataset.id === settings.instrument));
  saveSettings(); applyInstruments();
});

// ---------- settings dialog ----------
function openSettings(note) {
  $('#set-reader').value = settings.reader === 'gemini' ? 'gemini' : 'homr'; showReaderFields();
  $('#set-key').value = settings.apiKey; $('#set-key').type = 'password'; $('#set-showkey').checked = false;
  const m = $('#set-model'); m.textContent = '';
  for (const x of MODELS) m.add(new Option(x.label, x.id));
  if (!MODELS.some((x) => x.id === settings.model)) m.add(new Option(settings.model, settings.model));
  m.value = settings.model;
  const r = $('#set-reverb'); r.textContent = ''; for (const [k, v] of Object.entries(REVERBS)) r.add(new Option(v.label, k)); r.value = settings.reverb;
  $('#set-version').textContent = 'Sheet Player version ' + APP_VERSION + (pwa.isNative ? ' (Android app)' : ' (web app)');
  $('#set-howinstall').hidden = pwa.installKind() === 'none';
  $('#set-tap').checked = settings.tapPlays; $('#set-warn').checked = settings.showWarn; $('#set-awake').checked = settings.keepAwake;
  $('#set-theme').value = settings.theme === 'vintage' ? 'vintage' : 'modern';
  $('#dlg-settings').returnValue = ''; // Esc or Back must not count as Save
  $('#dlg-settings').showModal();
  if (note) toast(note, 4000);
}
$('#btn-settings').addEventListener('click', () => openSettings());
function showReaderFields() { const g = $('#set-reader').value === 'gemini'; $('#gemini-settings').hidden = !g; $('#reader-note').hidden = g; }
$('#set-reader').addEventListener('change', showReaderFields);
$('#set-showkey').addEventListener('change', (e) => { $('#set-key').type = e.target.checked ? 'text' : 'password'; });
$('#set-theme').addEventListener('change', (e) => applyTheme(e.target.value)); // show the look at once; Save keeps it
$('#dlg-settings').addEventListener('close', () => {
  if ($('#dlg-settings').returnValue !== 'ok') { applyTheme(settings.theme); return; }
  settings.theme = $('#set-theme').value;
  settings.reader = $('#set-reader').value; settings.apiKey = $('#set-key').value.trim(); settings.model = $('#set-model').value; settings.reverb = $('#set-reverb').value;
  settings.tapPlays = $('#set-tap').checked; settings.showWarn = $('#set-warn').checked; settings.keepAwake = $('#set-awake').checked;
  saveSettings(); if (engine.ready) engine.setReverb(settings.reverb);
  if (cur && document.body.dataset.screen === 'player') { renderPages(); if (view === 'clean') drawClean().catch(() => {}); }
});

// ---------- details dialog ----------
$('#btn-details').addEventListener('click', () => {
  if (!cur) return;
  const s = cur.song, k = s.key;
  $('#det-title').textContent = cur.rec.name;
  const w = s.warnings.slice(0, 12).map((x) => `<li>Page ${x.page}, measure ${x.measure}: ${x.what}</li>`).join('');
  $('#det-body').innerHTML = `<p><b>${s.measures.length}</b> measures · <b>${s.events.length}</b> notes · key <b>${keyName(k.fifths, k.mode)}</b> · tempo <b>${s.tempo ? '\u2669 = ' + s.tempo + ' (from the sheet)' : 'not found on the sheet (\u2669 = 72 used)'}</b> · lyrics <b>${s.verses ? s.verses + (s.verses === 1 ? ' verse' : ' verses') : 'none found'}</b></p>` +
    (s.warnings.length ? `<p>The AI was not sure about ${s.warnings.length} measure(s):</p><ul>${w}</ul>${s.warnings.length > 12 ? '<p>...</p>' : ''}<p>Orange boxes on the music show them. Listen and compare with the page.</p>` : '<p>No warnings.</p>') +
    (cur.rec.demo ? '<p>This is the demo song. The notes are exact, not from the AI.</p>' : '');
  $('#dlg-details').showModal();
});
$('#det-rename').addEventListener('click', async () => {
  const n = await ask({ title: 'Rename', input: cur.rec.name, ok: 'Save' });
  if (n) { cur.rec.name = n; cur.rec.updated = Date.now(); await store.putSong(cur.rec); $('#song-title').textContent = n; $('#det-title').textContent = n; }
});
$('#det-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(cur.rec.results)); toast('AI data copied'); } catch { toast('Cannot copy on this device'); }
});
$('#det-delete').addEventListener('click', async () => {
  const ok = await ask({ title: 'Delete this music?', text: cur.rec.name + '. This cannot be undone.', ok: 'Delete', danger: true });
  if (!ok) return;
  const job = jobs.get(cur.rec.id); if (job) job.ctl.abort();
  leavePlayer(); await store.deleteSong(cur.rec.id); $('#dlg-details').close(); history.back();
});

// ---------- reading new music: Scan opens the picker, reading starts at once, page 1 opens as soon as it is ready ----------
const warm = () => { if (settings.reader !== 'gemini') warmReader(); }; // the reader starts while you choose the pictures
const READ_SECONDS = 16; // the progress needle needs about this long for one page
const jobs = new Map(); // song id -> { ctl, page, total, t0, stage, opened, error }
let watchId = null; // the song shown on the reading screen
const unread = (rec) => (rec.pages || []).map((_, i) => i).filter((i) => !(rec.results || [])[i] && !(rec.failed || []).includes(i));
const readCount = (rec) => (rec.results || []).filter(Boolean).length;

function pickPictures() {
  if (settings.reader === 'gemini' && !settings.apiKey) { openSettings('Paste your Gemini API key first, or choose the Sheet Player reader.'); return; }
  warm();
  $('#in-pick').click(); // must run inside the tap, or the phone does not open the picker
}
$('#btn-scan').addEventListener('click', pickPictures);
$('#btn-repick').addEventListener('click', pickPictures);
$('#btn-demo').addEventListener('click', loadDemo);
$('#in-pick').addEventListener('change', async (e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) await startReading(files); });

async function pdfToBlobs(file, onPage) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  const limit = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
  // An old WebView cannot run the PDF worker. A failing Worker makes pdf.js work on the main thread instead.
  const realWorker = window.Worker;
  if (oldWebView) window.Worker = function () { throw new Error('worker off'); };
  let task;
  try { task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), wasmUrl: new URL('../vendor/wasm/', import.meta.url).href }); } finally { window.Worker = realWorker; }
  const doc = await limit(task.promise, 60000, 'The PDF did not open in 60 seconds');
  const out = [];
  const n = Math.min(doc.numPages, 12);
  for (let i = 1; i <= n; i++) {
    onPage && onPage(i, n);
    const page = await limit(doc.getPage(i), 60000, 'The PDF did not open in 60 seconds');
    const v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 2400 / Math.max(v1.width, v1.height) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await limit(page.render({ canvasContext: c.getContext('2d'), viewport: vp, canvas: c }).promise, 90000, 'Page ' + i + ' of the PDF did not draw in 90 seconds');
    out.push(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)));
  }
  if (doc.numPages > 12) toast('Only the first 12 pages were added.');
  return out;
}
function setBusyText(t) { const el = $('#scan-status'); el.textContent = t; el.classList.toggle('busy', !!t); }

async function startReading(files) {
  if (document.body.dataset.screen !== 'scan') nav('scan');
  watchId = null; $('#btn-repick').hidden = true; $('#btn-cancel-scan').hidden = false;
  showDial(null, 'Opening your pictures'); $('#dial-sub').textContent = 'Each page takes about 16 seconds.'; $('#scan-status').textContent = '';
  $('#needle').setAttribute('transform', 'rotate(-78 160 166)');
  const blobs = [];
  for (const f of files) {
    try {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        setBusyText('Opening the PDF...');
        blobs.push(...(await pdfToBlobs(f, (i, n) => setBusyText(`Opening the PDF: page ${i} of ${n}...`))));
      } else blobs.push(f);
    } catch (e) { toast('Could not open ' + f.name + ': ' + e.message, 4500); }
  }
  setBusyText('');
  if (!blobs.length) { showDial(null, 'No pictures to read'); $('#btn-repick').hidden = false; $('#btn-cancel-scan').hidden = true; return; }
  const now = Date.now();
  const rec = { id: store.newId(), name: 'New music ' + fmtDate(now), autoName: true, created: now, updated: now,
    pages: blobs.map((b) => ({ blob: b, w: 0, h: 0 })), results: blobs.map(() => null), failed: [], prefs: {},
    reader: settings.reader === 'gemini' ? settings.model : 'homr' };
  await store.putSong(rec);
  watchId = rec.id;
  runJob(rec);
}

/** The song as it is now: the open song object (so the screen sees each new page), or the saved one. */
async function liveRec(id) { return cur && cur.rec.id === id ? cur.rec : store.getSong(id); }

/** Reads the pages that are not read yet, one after the other. Works in the background on any screen. */
async function runJob(rec) {
  if (jobs.has(rec.id) || !unread(rec).length) return;
  const job = { id: rec.id, ctl: new AbortController(), page: -1, total: rec.pages.length, t0: Date.now(), stage: '', opened: false, error: '' };
  jobs.set(rec.id, job);
  try {
    for (const i of unread(rec)) {
      job.page = i; job.t0 = Date.now(); job.stage = 'Reading the notes';
      jobChanged(job);
      let live = await liveRec(rec.id);
      if (!live) return; // deleted
      try {
        let img, r;
        if (live.reader && live.reader !== 'homr') {
          const res = await scanPages({ pages: [{ blob: live.pages[i].blob }], apiKey: settings.apiKey, model: settings.model, signal: job.ctl.signal, onStatus: (st) => { job.stage = st.stage; } });
          [r] = res.results; [img] = res.images;
        } else {
          img = await prepareImage(live.pages[i].blob);
          r = await readPage({ img, title: readCount(live) === 0, signal: job.ctl.signal, onStage: (st) => { job.stage = st; } });
        }
        if (!r || !r.measures || !r.measures.length) throw new Error('No music was found in this picture.');
        live = await liveRec(rec.id);
        if (!live) return;
        live.pages[i] = { blob: img.blob, w: img.width, h: img.height };
        live.results[i] = r;
        if (live.autoName && r.title) { live.name = r.title; live.autoName = false; }
        live.updated = Date.now();
        await store.putSong(live);
        pageReady(live, job);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        console.error(e);
        live = await liveRec(rec.id);
        if (!live) return;
        (live.failed = live.failed || []).push(i);
        await store.putSong(live);
        job.error = e.message;
        if (live.pages.length > 1) toast(`Page ${i + 1} could not be read. ${e.message}`, 5000);
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') { job.error = e.message; toast(e.message, 5000); }
  } finally {
    jobs.delete(rec.id);
    jobEnded(job);
  }
}

function pageReady(rec, job) {
  if (cur && cur.rec.id === rec.id) { refreshSong().catch((e) => console.error(e)); return; }
  // the first page is ready: open the player now, the other pages go on in the background
  if (document.body.dataset.screen === 'scan' && watchId === rec.id && !job.opened) {
    job.opened = true;
    history.back();
    setTimeout(() => openSong(rec.id), 60);
    return;
  }
  if (document.body.dataset.screen === 'library') renderLibrary();
}
function jobChanged(job) {
  if (document.body.dataset.screen === 'library') renderLibrary();
  if (cur && cur.rec.id === job.id) updateBgRead();
  if (watchId === job.id) showDial(job);
}
async function jobEnded(job) {
  const rec = await store.getSong(job.id);
  if (rec && !readCount(rec) && !unread(rec).length) {
    // nothing could be read: say why, and let the person try other pictures
    await store.deleteSong(rec.id);
    if (watchId === job.id && document.body.dataset.screen === 'scan') {
      showDial(null, 'The music could not be read');
      setBusyText(''); $('#dial-sub').textContent = '';
      $('#scan-status').textContent = (job.error || 'No music was found.') + ' Use a sharp, flat photo with the whole page in the picture.';
      $('#btn-repick').hidden = false; $('#btn-cancel-scan').hidden = true;
    }
  }
  if (document.body.dataset.screen === 'library') renderLibrary();
  if (cur && cur.rec.id === job.id) updateBgRead();
}

/** Stops reading. The pages that are read stay. Pages that are not read are taken out of the song. */
async function stopJob(id) {
  const job = jobs.get(id);
  if (job) job.ctl.abort();
  const rec = await liveRec(id);
  if (!rec) return;
  const keep = rec.pages.map((_, i) => i).filter((i) => rec.results[i]);
  if (!keep.length) { await store.deleteSong(id); return; }
  rec.pages = keep.map((i) => rec.pages[i]); rec.results = keep.map((i) => rec.results[i]); rec.failed = [];
  await store.putSong(rec);
  if (cur && cur.rec.id === id) await refreshSong();
}
$('#btn-cancel-scan').addEventListener('click', async () => { if (watchId) await stopJob(watchId); watchId = null; history.back(); });
$('#bg-read-stop').addEventListener('click', async () => { if (cur) { await stopJob(cur.rec.id); toast('Stopped. The pages that are read stay.'); updateBgRead(); } });

// ---- the elevator dial: the needle moves over 16 seconds for each page; the lamps show the pages ----
(function drawTicks() {
  const g = $('#dial-ticks'); let html = '';
  for (let s = 0; s <= READ_SECONDS; s++) {
    const a = (Math.PI / 180) * (168 - (156 * s) / READ_SECONDS), big = s % 4 === 0; // the scale runs from 168 to 12 degrees
    const r1 = 128, r2 = big ? 114 : 120, cx = 160, cy = 166;
    html += `<line x1="${cx + r1 * Math.cos(a)}" y1="${cy - r1 * Math.sin(a)}" x2="${cx + r2 * Math.cos(a)}" y2="${cy - r2 * Math.sin(a)}" stroke="#3a2a1a" stroke-width="${big ? 2.4 : 1.2}"/>`;
    if (big) html += `<text x="${cx + 100 * Math.cos(a)}" y="${cy - 100 * Math.sin(a) + 6}" text-anchor="middle" class="dial-num">${s}</text>`;
  }
  g.innerHTML = html;
})();
const progressOf = (job) => (job && job.page >= 0 ? Math.min(0.96, (Date.now() - job.t0) / 1000 / READ_SECONDS) : 0);
function showDial(job, text) {
  const total = job ? job.total : 0;
  $('#dial-text').textContent = text || (job && job.page >= 0 ? `Reading page ${job.page + 1} of ${total}` : 'Getting ready');
  const fl = $('#floors');
  if (!job) { fl.textContent = ''; return; }
  liveRec(job.id).then((rec) => {
    if (!rec) return;
    fl.textContent = '';
    rec.pages.forEach((_, i) => {
      const el = document.createElement('span'); el.className = 'floor'; el.textContent = i + 1;
      el.dataset.state = rec.results[i] ? 'done' : (rec.failed || []).includes(i) ? 'fail' : i === job.page ? 'now' : 'wait';
      el.setAttribute('aria-label', `Page ${i + 1}: ${{ done: 'ready', fail: 'could not be read', now: 'reading', wait: 'waiting' }[el.dataset.state]}`);
      fl.append(el);
    });
  });
}
function tickProgress() {
  const scr = document.body.dataset.screen;
  if (scr === 'scan') {
    const job = watchId && jobs.get(watchId);
    const p = progressOf(job);
    $('#needle').setAttribute('transform', `rotate(${-78 + 156 * p} 160 166)`);
    const secs = job && job.page >= 0 ? Math.round((Date.now() - job.t0) / 1000) : 0;
    if (job && job.page >= 0) $('#dial-sub').textContent = secs <= READ_SECONDS ? `${job.stage || 'Reading the notes'}. About ${Math.max(1, READ_SECONDS - secs)} seconds more.` : 'Almost ready.';
  } else if (scr === 'player' && cur && jobs.has(cur.rec.id)) {
    $('#bg-read-bar').style.width = (progressOf(jobs.get(cur.rec.id)) * 100).toFixed(1) + '%';
  }
}
function updateBgRead() {
  const job = cur && jobs.get(cur.rec.id);
  $('#bg-read').hidden = !job;
  if (job) $('#bg-read-text').textContent = `Reading page ${job.page + 1} of ${job.total}`;
}

// ---------- install help (web app) ----------
const SHARE_ICON = '<svg class="ic-share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
function renderInstallCard(force = false) {
  const card = $('#install-card'), kind = pwa.installKind();
  let hidden = kind === 'none';
  try { if (!force && localStorage.getItem('sp.installHidden') === '1') hidden = true; } catch { /* ignore */ }
  card.hidden = hidden; if (hidden) return;
  const steps = $('#ic-steps'); steps.textContent = '';
  const add = (html) => { const li = document.createElement('li'); li.innerHTML = html; steps.append(li); };
  const noteEl = $('#ic-note'); noteEl.textContent = '';
  $('#ic-copy').hidden = true; $('#ic-install').hidden = true;
  if (kind === 'ios-safari') {
    $('#ic-title').textContent = 'Put Sheet Player on your Home Screen';
    add(`Tap the Share button ${SHARE_ICON} (a square with an arrow). It is at the bottom of Safari. On an iPad it is at the top.`);
    add('Scroll down. Tap <b>Add to Home Screen</b>.');
    add('Tap <b>Add</b>.');
    add('Open <b>Sheet Player</b> from your Home Screen. The first start loads the sounds (about 32 MB). Use Wi-Fi.');
  } else if (kind === 'ios-inapp' || kind === 'ios-other') {
    $('#ic-title').textContent = 'Open this link in Safari first';
    add('This page is open inside another app. An app can only be installed from Safari.');
    add('Tap <b>Copy link</b> below. Open <b>Safari</b>. Paste the link in the address bar.');
    add('Then tap the Share button and <b>Add to Home Screen</b>.');
    $('#ic-copy').hidden = false;
  } else if (kind === 'android') {
    $('#ic-title').textContent = 'Install Sheet Player';
    if (pwa.canPromptInstall()) { add('Tap <b>Install</b>.'); $('#ic-install').hidden = false; }
    else { add('Tap the menu button (three dots) in Chrome.'); add('Tap <b>Install app</b> or <b>Add to Home screen</b>.'); }
  }
  noteEl.textContent = 'You do not need an app store.';
}
document.addEventListener('sp-installable', () => renderInstallCard());
$('#ic-hide').addEventListener('click', () => { try { localStorage.setItem('sp.installHidden', '1'); } catch { /* ignore */ } $('#install-card').hidden = true; });
$('#ic-install').addEventListener('click', async () => { await pwa.promptInstall(); renderInstallCard(); });
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* try the old way */ }
  try { const a = document.createElement('textarea'); a.value = t; a.style.cssText = 'position:fixed;opacity:0'; document.body.append(a); a.select(); a.setSelectionRange(0, t.length); const ok = document.execCommand('copy'); a.remove(); return ok; } catch { return false; }
}
$('#ic-copy').addEventListener('click', async () => toast((await copyText(pwa.webBase())) ? 'Link copied. Paste it in Safari.' : 'Could not copy the link.'));
$('#set-howinstall').addEventListener('click', () => {
  $('#dlg-settings').close('cancel');
  try { localStorage.removeItem('sp.installHidden'); } catch { /* ignore */ }
  if (document.body.dataset.screen !== 'library') history.back();
  setTimeout(() => { renderInstallCard(true); const c = $('#install-card'); if (!c.hidden) c.scrollIntoView({ block: 'center' }); }, 80);
});

// ---------- send a song / add a song from a link ----------
async function songLink(rec) { return pwa.webBase() + '#s=' + (await encodeSong(rec.name, rec.results)); }
$('#det-send').addEventListener('click', async () => {
  if (!cur) return;
  try {
    const url = await songLink(cur.rec);
    const name = cur.rec.name;
    if (navigator.share) {
      try { await navigator.share({ title: 'Sheet Player: ' + name, text: 'Sheet Player song: ' + name + '\nOpen the app, tap "Add a song from a link", and paste this link.', url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    toast((await copyText(url)) ? 'Link copied. Send it in a message.' : 'Could not share the song.', 3500);
  } catch (e) { toast('Could not make the link: ' + e.message, 4000); }
});

/** Adds a song from a code (the text after #s=). Asks first. Returns true when the song was added or already there. */
async function importCode(code, { link = '' } = {}) {
  let got;
  try { got = await decodeSong(code); } catch (e) { toast(e.message, 5000); return false; }
  const id = idFor(code);
  if (await store.getSong(id)) { toast('This song is already in your list.'); await openSong(id); return true; }
  const song = buildSong(got.results, { noBox: true });
  const d = $('#dlg-import');
  $('#imp-text').textContent = `${got.name} · ${song.measures.length} measures`;
  // On an iPhone the Home Screen app and Safari keep separate lists. A link opened in Safari adds the song to Safari only.
  const inTab = pwa.installKind() !== 'none' && pwa.isIOS;
  $('#imp-note').hidden = !inTab; $('#imp-copy').hidden = !inTab;
  $('#imp-note').textContent = 'You are in Safari. A song added here is not in the app on your Home Screen. To add it there: tap Copy link, open the app from your Home Screen, tap "Add a song from a link", and paste.';
  $('#imp-ok').textContent = inTab ? 'Add here' : 'Add song';
  $('#imp-copy').onclick = async () => toast((await copyText(link || (pwa.webBase() + '#s=' + code))) ? 'Link copied.' : 'Could not copy the link.');
  const ok = await new Promise((res) => { d.onclose = () => res(d.returnValue === 'ok'); d.showModal(); });
  if (!ok) return false;
  const now = Date.now();
  await store.putSong({ id, name: got.name, created: now, updated: now, pages: [], results: got.results, prefs: {}, shared: true });
  await renderLibrary();
  await openSong(id);
  return true;
}
async function handleHash() {
  const m = /^#s=([01][A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(history.state, '', location.pathname + location.search); // take the code out of the address
  await importCode(m[1]);
}
window.addEventListener('hashchange', handleHash);

$('#btn-paste').addEventListener('click', () => { $('#paste-box').value = ''; $('#paste-err').hidden = true; $('#dlg-paste').showModal(); });
$('#paste-btn').addEventListener('click', async () => {
  try { $('#paste-box').value = await navigator.clipboard.readText(); $('#paste-err').hidden = true; } catch { $('#paste-err').textContent = 'Could not read the clipboard. Touch the box and choose Paste.'; $('#paste-err').hidden = false; }
});
$('#paste-ok').addEventListener('click', async () => {
  const code = codeFromText($('#paste-box').value);
  if (!code) { $('#paste-err').textContent = 'This is not a Sheet Player song link.'; $('#paste-err').hidden = false; return; }
  $('#dlg-paste').close('ok');
  await importCode(code);
});

// ---------- start ----------
renderLibrary();
renderInstallCard();
pwa.unlockOnFirstTap(() => engine.ctx);
pwa.keepStorage();
pwa.registerOffline(() => { if (document.body.dataset.screen === 'library') location.reload(); else toast('A new version is ready. Close the app and open it again.', 5000); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && player && player.playing && engine.ctx && engine.ctx.state !== 'running') engine.ctx.resume().catch(() => {}); });
handleHash();
window.SheetPlayer = { importCode, songLink, pwa, get clean() { return clean; }, get view() { return view; }, showView, engine, get player() { return player; }, get cur() { return cur; }, settings, enginePromise, store, ask, openSong }; // used by tests
