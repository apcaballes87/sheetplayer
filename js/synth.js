// synth.js - sound engine. Real instrument samples (GeneralUser GS sound bank) through the SpessaSynth player.
import { WorkletSynthesizer } from '../vendor/spessasynth_lib.js';

export const INSTRUMENTS = [
  { id: 'organ', name: 'Church Organ', program: 19 },
  { id: 'reed', name: 'Reed Organ', program: 20 },
  { id: 'piano', name: 'Grand Piano', program: 0 },
  { id: 'harpsichord', name: 'Harpsichord', program: 6 },
  { id: 'flute', name: 'Flute', program: 73 },
  { id: 'clarinet', name: 'Clarinet', program: 71 },
  { id: 'oboe', name: 'Oboe', program: 68 },
  { id: 'violin', name: 'Violin', program: 40 },
  { id: 'cello', name: 'Cello', program: 42 },
  { id: 'strings', name: 'String Ensemble', program: 48 },
  { id: 'choir', name: 'Choir "Aah"', program: 52 },
  { id: 'voice', name: 'Voices "Ooh"', program: 53 },
  { id: 'harp', name: 'Harp', program: 46 },
  { id: 'trumpet', name: 'Trumpet', program: 56 },
  { id: 'horn', name: 'French Horn', program: 60 },
  { id: 'vibes', name: 'Vibraphone', program: 11 },
  { id: 'musicbox', name: 'Music Box', program: 10 },
  { id: 'guitar', name: 'Nylon Guitar', program: 24 },
];
export const REVERBS = {
  church: { label: 'Church', sec: 3.8, decay: 2.1, wet: 0.42 },
  hall: { label: 'Hall', sec: 2.2, decay: 2.4, wet: 0.28 },
  room: { label: 'Room', sec: 0.9, decay: 3.0, wet: 0.14 },
  off: { label: 'Dry', sec: 0.1, decay: 2, wet: 0 },
};
export const VOICE_CH = { S: 0, A: 1, T: 2, B: 3 };

function makeImpulse(ctx, { sec, decay }) {
  const len = Math.floor(ctx.sampleRate * sec);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const k = i / len;
      const x = (Math.random() * 2 - 1) * Math.pow(1 - k, decay);
      lp += (x - lp) * (0.62 * (1 - k) + 0.06); // the tail gets darker with time
      d[i] = lp * 2.2;
    }
  }
  return buf;
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Cannot load sounds: ' + res.status);
  const total = Number(res.headers.get('content-length')) || 0; // can be the zipped size, so it is only a guide
  if (!res.body) { const b = await res.arrayBuffer(); onProgress && onProgress(1); return b; }
  const reader = res.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress && total && onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  onProgress && onProgress(1);
  return out.buffer;
}

export class SoundEngine {
  constructor() { this.ready = false; this.reverbName = 'church'; this._ir = {}; }

  async init(onProgress) {
    const ctx = (this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }));
    await ctx.audioWorklet.addModule('./vendor/spessasynth_processor.min.js');
    const buf = await fetchWithProgress('./assets/GeneralUser-GS.sf2', (p) => onProgress && onProgress(p * 0.9));
    const synth = (this.synth = new WorkletSynthesizer(ctx));
    await synth.soundBankManager.addSoundBank(buf, 'main');
    await synth.isReady;
    onProgress && onProgress(1);
    this.master = ctx.createGain(); this.master.gain.value = 0.85;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -10; this.comp.ratio.value = 3; this.comp.attack.value = 0.01; this.comp.release.value = 0.25;
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.conv = ctx.createConvolver();
    synth.connect(this.dry); synth.connect(this.conv);
    this.conv.connect(this.wet);
    this.dry.connect(this.master); this.wet.connect(this.master);
    this.master.connect(this.comp); this.comp.connect(ctx.destination);
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 8192; this.comp.connect(this.analyser); // used by the self-test
    this.setReverb(this.reverbName);
    this.ready = true;
  }

  now() { return this.ctx.currentTime; }
  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  setReverb(name) {
    const r = REVERBS[name] || REVERBS.church;
    this.reverbName = name;
    if (!this.ctx) return;
    if (!this._ir[name]) this._ir[name] = makeImpulse(this.ctx, r);
    this.conv.buffer = this._ir[name];
    this.wet.gain.value = r.wet;
    this.dry.gain.value = 1 - r.wet * 0.3;
  }

  /** One metronome click at an audio time. It does not go through the reverb, so it stays short and clear. */
  click(time, accent = false) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (!this.clickOut) { this.clickOut = ctx.createGain(); this.clickOut.gain.value = 0.5; this.clickOut.connect(ctx.destination); }
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(accent ? 1760 : 1175, time);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(accent ? 1 : 0.6, time + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, time + (accent ? 0.06 : 0.045));
    o.connect(g); g.connect(this.clickOut);
    o.start(time); o.stop(time + 0.08);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  /** Give one voice an instrument (General MIDI program number). */
  setProgram(voice, program) {
    const ch = VOICE_CH[voice];
    this.synth.controllerChange(ch, 0, 0); this.synth.controllerChange(ch, 32, 0); // bank 0
    this.synth.programChange(ch, program);
    this.synth.controllerChange(ch, 7, 110);
  }
}
