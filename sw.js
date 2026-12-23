/* ============================================================
   Hanbit service worker
   ------------------------------------------------------------
   The whole app is one HTML file with no external requests, so
   this is deliberately small. Its only jobs are:
     · make the app open instantly and work with no signal
     · pick up a new version without ever showing a broken page
   Strategy is stale-while-revalidate: serve the cached copy
   immediately and fetch a fresh one in the background. The page
   decides when to swap — it applies an update on its own as soon
   as you are idle, and holds off while you are mid-session so a
   reload can never eat the card you were halfway through. Study
   progress lives in localStorage and is never touched here.
   ============================================================ */

const VERSION = 'hanbit-v11';
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/av-jiwoo.webp',
  './icons/av-minseo.webp',
  './icons/av-minsu.webp',
  './audio/manifest.json'
];

/* Character art is not precached either. The starter tiger is an inline SVG,
   so a first run needs none of it, and everything else arrives one portrait
   at a time as characters are won — the runtime handler below keeps each. */

/* The recorded lines are deliberately NOT precached: 122 clips is several
   megabytes and would make the first install crawl. The runtime handler
   below caches each clip the first time it plays, so a conversation you
   have listened to once works offline afterwards. */

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      // addAll is all-or-nothing; a single missing icon must not stop the
      // app itself from being cached, so each entry is allowed to fail.
      // cache: 'reload' — straight from the network. GitHub Pages lets the
      // browser keep a copy for ten minutes, and installing a new version
      // from that copy would bake the OLD page into the new cache.
      .then(c => Promise.all(CORE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

/* Every deploy is a new cache, and the old one is thrown away. Two things
   are worth carrying across first: the chess engine (two megabytes that do
   not change from one deploy to the next; its file name carries its
   version) and the puzzle set. Without this, the first game after any
   update needed a connection again, and an update that arrived just
   before a flight left the chess course with nothing to show. A stale
   puzzle file is refreshed by the fetch handler the next time it is read. */
const KEEP = /\/(engine|data)\//;
async function carryOver(keys) {
  const fresh = await caches.open(VERSION);
  for (const k of keys) {
    if (k === VERSION) continue;
    const old = await caches.open(k);
    for (const req of await old.keys()) {
      if (!KEEP.test(new URL(req.url).pathname) || await fresh.match(req)) continue;
      const res = await old.match(req);
      if (res) await fresh.put(req, res);
    }
  }
}

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => carryOver(keys).catch(() => {}).then(() => keys))
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data === 'skip-waiting') self.skipWaiting();
  if (e.data === 'check-shell') e.waitUntil(refreshShell(null).catch(() => {}));
});

/* The app is one HTML file, and most deploys change only that file. The
   worker itself stays byte-identical, so the browser never sees a "new
   worker" and the waiting/skip-waiting path above never fires — an
   installed phone could sit on an old build for weeks, and did. So the
   background refresh does its own comparison: when the fresh index.html
   differs from the cached one, every open page is told, and the page
   reloads into it as soon as it is idle. */
async function refreshShell(req) {
  // A navigate Request cannot take a RequestInit, so the page-triggered
  // check fetches by URL with the HTTP cache bypassed instead.
  // Revalidated either way (a cheap 304 when nothing changed). A plain
  // fetch(req) could be answered from the browser's own ten-minute copy and
  // compare the old page against itself.
  const res = await (req ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch('./index.html', { cache: 'no-store' }));
  if (!res || !res.ok) return res;
  const cache = await caches.open(VERSION);
  const old = await cache.match('./index.html');
  const [before, after] = await Promise.all([old ? old.clone().text() : '', res.clone().text()]);
  await cache.put('./index.html', res.clone());
  if (old && before !== after) {
    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach(c => c.postMessage('shell-updated'));
  }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: cached shell first so the app opens with no signal,
  // with a background refresh for next time.
  if (req.mode === 'navigate') {
    e.respondWith(
      caches.match('./index.html').then(hit => {
        const net = refreshShell(req).catch(() => hit);
        e.waitUntil(net.catch(() => {}));
        return hit || net;
      })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
