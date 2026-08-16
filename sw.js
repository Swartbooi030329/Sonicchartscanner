/* Sonic.Chart.Scanner service worker — app-shell cache, network-first API */
const CACHE = 'sonic-v2';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/sonic-bot.png', '/manifest.webmanifest', '/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // API calls: network-first, no caching of private data (auth, journal, subs)
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(fetch(e.request).catch(() => new Response(JSON.stringify({ error: 'You are offline — market data needs a connection.' }), { status: 503, headers: { 'Content-Type': 'application/json' } })));
    return;
  }
  // static shell: cache-first, update in background
  e.respondWith(
    caches.match(e.request).then(cached => {
      const fetching = fetch(e.request).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
        return res;
      }).catch(() => cached);
      return cached || fetching;
    })
  );
});
