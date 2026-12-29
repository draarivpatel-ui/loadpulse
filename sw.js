/*
 * LoadPulse Service Worker
 * Cache-first strategy for full offline support.
 * Zero external URLs cached. All assets are same-origin.
 */

const CACHE_NAME = 'loadpulse-v32';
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
  'js/engine/roster-triage.js',
  'js/engine/plan-session.js',
  'js/engine/coach-summary.js',
  'js/engine/evidence-pack.js',
  'js/taper.js',
  'js/rtp.js',
  'js/load-composer.js',
  'js/charts/charts.js',
  'js/charts/taper-chart.js',
  'js/charts/rtp-chart.js',
  'js/charts/composer-chart.js',
  'js/ui/theme.js',
  'js/ui/session-check.js',
  'js/ui/demo.js',
  'js/ui/export.js',
  'js/ui/share-link.js',
  'js/ui/print-sheet.js',
  'js/ui/composer-panel.js',
  'js/data/real-runners-summary.js',
  'js/data/multiseed-ablation.js',
  'js/data/wilson.js',
  'js/data/cluster-bootstrap.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          ASSETS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' }))
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME)
            .map((n) => caches.delete(n))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Only handle same-origin GET requests
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          // Cache successful same-origin responses (awaited, not fire-and-forget)
          if (response.ok) {
            return cache.put(event.request, response.clone()).then(() => response);
          }
          return response;
        }).catch(() => {
          // Offline fallback: serve index.html for navigations only
          if (event.request.mode === 'navigate') {
            return cache.match('index.html', { ignoreSearch: true });
          }
          return new Response('Offline', { status: 503 });
        });
      })
    )
  );
});
