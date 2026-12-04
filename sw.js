// sw.js - lets Sheet Player work without a network.
// Small files (the app itself) are saved with the build id. Big files (sounds, sheet drawing) are saved once.
// tools/make-web.mjs writes the real lists and ids into the three lines below.
const BUILD = '0.9.2-ab94abe8';
const BIGID = 'e046c1a4';
const SHELL_FILES = ["./","demo/demo.json","demo/page1.jpg","demo/page2.jpg","fonts/atkinson-hyperlegible-next-latin-400-normal.woff2","fonts/atkinson-hyperlegible-next-latin-600-normal.woff2","fonts/atkinson-hyperlegible-next-latin-700-normal.woff2","fonts/cinzel-latin-600-normal.woff2","fonts/cinzel-latin-700-normal.woff2","fonts/eb-garamond-latin-400-italic.woff2","fonts/eb-garamond-latin-400-normal.woff2","fonts/eb-garamond-latin-500-normal.woff2","fonts/eb-garamond-latin-600-normal.woff2","icons/apple-touch-icon.png","icons/favicon-32.png","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","index.html","js/ai.js","js/app.js","js/clean.js","js/config.js","js/engrave.js","js/musicxml.js","js/player.js","js/polyfills.js","js/pwa.js","js/reader.js","js/score.js","js/share.js","js/store.js","js/synth.js","js/version.js","manifest.webmanifest","style.css","theme-modern.css","theme-vintage.css"]; /*__SHELL__*/
const BIG_FILES = ["assets/GeneralUser-GS.sf2","vendor/pdf.min.mjs","vendor/pdf.worker.min.mjs","vendor/spessasynth_lib.js","vendor/spessasynth_processor.min.js","vendor/verovio.js","vendor/wasm/jbig2.wasm","vendor/wasm/jbig2_nowasm_fallback.js","vendor/wasm/openjpeg.wasm","vendor/wasm/openjpeg_nowasm_fallback.js","vendor/wasm/qcms_bg.wasm","vendor/wasm/quickjs-eval.js","vendor/wasm/quickjs-eval.wasm"]; /*__BIG__*/

const SHELL = 'sp-shell-' + BUILD, BIG = 'sp-big-' + BIGID;
const abs = (f) => new URL(f, self.registration.scope).href;
const dev = BUILD === 'dev';

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    if (!dev) {
      const c = await caches.open(SHELL);
      await c.addAll(SHELL_FILES.map((f) => new Request(abs(f), { cache: 'reload' })));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if ((k.startsWith('sp-shell-') && k !== SHELL) || (k.startsWith('sp-big-') && k !== BIG)) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (dev || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  e.respondWith(answer(req, url, e));
});

async function answer(req, url, e) {
  if (req.mode === 'navigate') {
    return (await caches.match(abs('index.html'), { cacheName: SHELL })) || fetch(req);
  }
  if (/\/(vendor|assets)\//.test(url.pathname)) {
    const c = await caches.open(BIG);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.status === 200) e.waitUntil(c.put(req, res.clone()).catch(() => {}));
    return res;
  }
  const hit = await caches.match(req, { cacheName: SHELL, ignoreSearch: true });
  return hit || fetch(req);
}

// The page asks us to save the big files once, so the app also works offline later.
self.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'warm' || dev) return;
  e.waitUntil((async () => {
    const c = await caches.open(BIG);
    for (const f of BIG_FILES) {
      try {
        const u = abs(f);
        if (await c.match(u)) continue;
        const res = await fetch(u);
        if (res.ok && res.status === 200) await c.put(u, res);
      } catch { /* try again at the next start */ }
    }
    const all = await self.clients.matchAll();
    for (const cl of all) cl.postMessage({ type: 'warm-done' });
  })());
});
