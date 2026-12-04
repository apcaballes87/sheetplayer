// pwa.js - everything for the web app on a phone: what device this is, the install help,
// the offline helper (service worker), and the iPhone sound fixes.
import { WEB_URL } from './config.js';

const ua = navigator.userAgent || '';
export const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = /Android/i.test(ua);
export const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
export const isStandalone = navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);

/** Which install help fits this browser. 'none' = no help is needed (already installed, the Android app, or a computer). */
export function installKind() {
  if (isNative || isStandalone) return 'none';
  if (isIOS) {
    if (/FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|Messenger|WhatsApp|Snapchat|Twitter|TikTok|GSA\//i.test(ua) || !/Safari\//.test(ua)) return 'ios-inapp';
    if (/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua)) return 'ios-other';
    return 'ios-safari';
  }
  if (isAndroid) return 'android';
  return 'none';
}

/** The public link of the app. In the Android app and on localhost the page address is no use, so we use the saved one. */
export function webBase() {
  if (isNative || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return WEB_URL;
  return location.origin + location.pathname;
}

// ---------- offline helper ----------
let swReady = null;
export function registerOffline(onUpdate) {
  if (isNative || !('serviceWorker' in navigator)) return;
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && onUpdate) onUpdate(); });
  swReady = navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).catch((e) => { console.warn('offline helper failed', e); return null; });
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'warm-done') document.documentElement.dataset.offline = 'ready'; });
}
/** Ask the helper to save the big files now, so the app also works offline later. */
export async function warmOffline() {
  try { const reg = await swReady; if (reg && reg.active) reg.active.postMessage({ type: 'warm' }); } catch { /* ignore */ }
}
export async function keepStorage() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignore */ }
}

// ---------- the Android install button ----------
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; document.dispatchEvent(new Event('sp-installable')); });
export const canPromptInstall = () => !!installEvent;
export async function promptInstall() { if (!installEvent) return false; installEvent.prompt(); try { await installEvent.userChoice; } catch { /* ignore */ } installEvent = null; return true; }

// ---------- iPhone sound ----------
// The silent switch on an iPhone mutes Web Audio. A playing <audio> element keeps the sound on, and so does audioSession "playback".
let silent = null, silentUrl = null;
function silentWav() {
  if (silentUrl) return silentUrl;
  const rate = 8000, n = rate; // 1 second, 16 bit, mono
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
  silentUrl = URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
  return silentUrl;
}
export function soundSession() { try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* old iOS */ } }
/** Call this inside a tap. It starts the silent sound loop. */
export function silentOn() {
  soundSession();
  try {
    if (!silent) { silent = new Audio(); silent.src = silentWav(); silent.loop = true; silent.setAttribute('playsinline', ''); silent.preload = 'auto'; }
    const p = silent.play(); if (p && p.catch) p.catch(() => {});
  } catch { /* ignore */ }
}
export function silentOff() { try { silent && silent.pause(); } catch { /* ignore */ } }
/** The first tap on the screen opens the sound system. iOS needs this. */
export function unlockOnFirstTap(getCtx) {
  const go = () => {
    for (const t of ['pointerdown', 'touchend', 'click']) document.removeEventListener(t, go, true);
    soundSession();
    try {
      const ctx = getCtx(); if (!ctx) return;
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      const s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, 22050); s.connect(ctx.destination); s.start(0);
    } catch { /* ignore */ }
  };
  for (const t of ['pointerdown', 'touchend', 'click']) document.addEventListener(t, go, true);
}
/** Starts the sound. Gives false when the phone does not answer in 2 seconds (a known bug of Home Screen apps on iOS 26). */
export async function resumeWithWatchdog(engine, ms = 2000) {
  if (!engine.ctx) return false;
  if (engine.ctx.state === 'running') return true;
  const ok = await Promise.race([engine.ctx.resume().then(() => engine.ctx.state === 'running', () => false), new Promise((r) => setTimeout(() => r(false), ms))]);
  return ok;
}
