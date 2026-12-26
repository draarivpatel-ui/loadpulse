/*
 * LoadPulse Service Worker
 * Cache-first strategy for full offline support.
 * Zero external URLs cached. All assets are same-origin.
 */

const CACHE_NAME = 'loadpulse-v12';
const CACHE_PREFIX = 'loadpulse-';

const ASSETS = [
  './',
  'index.html',
  'css/styles.css',
  'js/main.js',
  'js/version.js',
  'js/engine/ewma.js',
  'js/engine/banister.js',
  'js/engine/injury-risk.js',
  'js/engine/ablation.js',
  'js/engine/datasets.js',
  'js/engine/csv.js',
  'js/engine/optimizer.js',
  'js/engine/compare.js',
  'js/engine/triage.js',
  'js/engine/plan-session.js',
  'js/charts/charts.js',
  'js/ui/theme.js',
  'js/ui/demo.js',
  'js/ui/export.js',
  'js/data/real-runners-summary.js',
  'js/data/multiseed-ablation.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' }))
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME)
          .map((n) => caches.delete(n))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Only handle same-origin GET requests
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          // Cache successful same-origin responses
          if (response.ok) {
            const clone = response.clone();
            cache.put(event.request, clone);
          }
          return response;
        }).catch(() => {
          // Offline fallback: serve index.html for navigations
          if (event.request.mode === 'navigate') {
            return cache.match('index.html');
          }
          return new Response('Offline', { status: 503 });
        });
      })
    )
  );
});
