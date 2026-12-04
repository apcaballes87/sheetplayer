// player.js - plays a song through a synth. The synth needs noteOn, noteOff, stopAll, controllerChange.
// "now" gives the audio clock in seconds. Speed, key, voice and metronome switches work while playing.
import { VOICES, measureAtBeat, metronomeClicks } from './score.js';

const CH = { S: 0, A: 1, T: 2, B: 3 }; // MIDI channel of each voice
const VEL = { S: 108, A: 96, T: 96, B: 104 };

export class Player {
  constructor(synth, now, opts = {}) {
    this.synth = synth;
    this.now = now;
    this.lookahead = opts.lookahead ?? 0.06; // notes are sent this far before they sound
    this.lead = opts.lead ?? 0.15; // a new start waits this long, so old queued notes die first
    this.tickMs = opts.tickMs ?? 15;
    this.offs = []; // note-off events that wait here (not in the synth queue), so a jump can cancel them
    this.song = null;
    this.speed = 1;
    this.transpose = 0;
    this.voices = { S: true, A: true, T: true, B: true };
    this.playing = false;
    this.startBeat = 0; // the start marker (beat)
    this.pos = 0; // last known position when stopped
    this.ref = { time: 0, beat: 0 };
    this.idx = 0;
    this.timer = null;
    this.onEnd = null;
    this.metronome = false; // clicks on each beat when true
    this.clicker = null; // function (time, accent): makes one click. The app gives it.
    this.cidx = 0;
    this._clicks = null;
  }

  get clicks() { return this._clicks || (this._clicks = this.song ? metronomeClicks(this.song) : []); }

  get baseBpm() { return (this.song && this.song.tempo) || 72; }
  get bpm() { return this.baseBpm * this.speed; }

  load(song) {
    this.stop();
    this.song = song;
    this._clicks = null;
    this.startBeat = 0;
    this.pos = 0;
  }

  /** A longer version of the same song (one more page was read). If it plays, it goes on without a break. */
  replaceSong(song) {
    const oldEv = this.song ? this.song.events : [], oldClicks = this._clicks || [];
    const sent = this.idx > 0 && oldEv[this.idx - 1] ? oldEv[this.idx - 1].abs : -Infinity;
    const sentClick = this.cidx > 0 && oldClicks[this.cidx - 1] ? oldClicks[this.cidx - 1].abs : -Infinity;
    this.song = song; this._clicks = null;
    if (!this.playing) return;
    let i = 0; const ev = song.events;
    while (i < ev.length && ev[i].abs <= sent + 1e-6) i++; // notes up to here were already sent to the synth
    this.idx = i;
    const cl = this.clicks; let c = 0;
    while (c < cl.length && cl[c].abs <= sentClick + 1e-6) c++;
    this.cidx = c;
  }

  _beatToTime(b) { return this.ref.time + ((b - this.ref.beat) * 60) / this.bpm; }
  _timeToBeat(t) { return this.ref.beat + ((t - this.ref.time) * this.bpm) / 60; }

  getBeat() {
    if (!this.song) return 0;
    if (!this.playing) return this.pos;
    return Math.max(0, Math.min(this._timeToBeat(this.now()), this.song.endBeat));
  }

  setSpeed(s) {
    s = Math.max(0.25, Math.min(2, s));
    if (this.playing) this._rebase();
    this.speed = s;
  }

  _rebase() { // keep the position the same when the speed changes
    const t = this.now();
    this.ref = { time: t, beat: this._timeToBeat(t) };
  }

  setMetronome(on) {
    this.metronome = !!on;
    if (this.metronome && this.playing) this._seekClicks(this._timeToBeat(this.now() + this.lookahead));
  }

  _seekClicks(beat) {
    const cl = this.clicks;
    let i = 0;
    while (i < cl.length && cl[i].abs < beat - 1e-6) i++;
    this.cidx = i;
  }

  setTranspose(semis) { this.transpose = Math.max(-12, Math.min(12, Math.round(semis))); }

  setVoice(v, on) {
    this.voices[v] = !!on;
    if (!on) this.synth.controllerChange(CH[v], 123, 0); // all notes off on this voice
  }

  setStart(beat) { this.startBeat = beat; if (!this.playing) this.pos = beat; }

  /** Start at a beat. Notes that sound over this beat start again, so a jump or resume sounds right. */
  playFrom(beat) {
    if (!this.song) return;
    this._silence(0.085);
    const t0 = this.now() + this.lead;
    this.ref = { time: t0, beat };
    const ev = this.song.events;
    this.idx = 0;
    while (this.idx < ev.length && ev[this.idx].abs < beat - 1e-6) {
      const e = ev[this.idx];
      if (e.abs + e.dur > beat + 0.05) this._note(e, t0, e.abs + e.dur - beat);
      this.idx++;
    }
    this._seekClicks(beat);
    this.playing = true;
    this.pos = beat;
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), this.tickMs);
    if (this.timer && this.timer.unref) this.timer.unref(); // lets Node tests end
  }

  play() { this.playFrom(this.playing ? this.getBeat() : this.pos); }

  pause() {
    if (!this.playing) return;
    this.pos = this.getBeat();
    this.playing = false;
    clearInterval(this.timer);
    this._silence();
  }

  stop() { // back to the start marker
    const was = this.playing;
    this.playing = false;
    clearInterval(this.timer);
    if (was) this._silence();
    this.pos = this.startBeat;
  }

  _silence(delay = 0.09) {
    this.offs.length = 0;
    this.synth.stopAll(true);
    // notes that were already queued in the synth start up to "lookahead" later: stop them too
    const h = setTimeout(() => this.synth.stopAll(true), delay * 1000);
    if (h && h.unref) h.unref();
  }

  _note(e, t, durBeats) {
    if (!this.voices[e.v]) return;
    const secs = (durBeats * 60) / this.bpm;
    const gap = Math.min(0.045, secs * 0.15);
    const midi = e.midi + this.transpose;
    if (midi < 0 || midi > 127) return;
    this.synth.noteOn(CH[e.v], midi, VEL[e.v], { time: t });
    const off = { t: t + Math.max(0.03, secs - gap), ch: CH[e.v], midi };
    let i = this.offs.length;
    while (i > 0 && this.offs[i - 1].t > off.t) i--;
    this.offs.splice(i, 0, off);
  }

  tick() {
    if (!this.playing) return;
    const now = this.now();
    const horizon = now + this.lookahead;
    const ev = this.song.events;
    while (this.idx < ev.length) {
      const e = ev[this.idx];
      const t = this._beatToTime(e.abs);
      if (t > horizon) break;
      this._note(e, Math.max(t, now), e.dur);
      this.idx++;
    }
    const cl = this.clicks;
    while (this.cidx < cl.length) {
      const c = cl[this.cidx];
      const t = this._beatToTime(c.abs);
      if (t > horizon) break;
      if (this.metronome && this.clicker && t > now - 0.03) this.clicker(Math.max(t, now), c.accent);
      this.cidx++;
    }
    while (this.offs.length && this.offs[0].t <= horizon) {
      const o = this.offs.shift();
      this.synth.noteOff(o.ch, o.midi, { time: o.t });
    }
    if (this.idx >= ev.length && this._timeToBeat(now) >= this.song.endBeat + 0.3) {
      this.playing = false;
      clearInterval(this.timer);
      this.pos = this.startBeat;
      this._silence();
      if (this.onEnd) this.onEnd();
    }
  }
}
export { VOICES, measureAtBeat };
