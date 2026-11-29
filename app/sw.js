// Bump CACHE on every release so clients fetch the new shell.
const CACHE = 'liftlog-v1';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'icon.svg',
  'js/main.js',
  'js/model.js',
  'js/store.js',
  'js/engine.js',
  'js/units.js',
  'js/seed.js',
  'js/io.js',
  'js/sync.js',
  'js/ui/dom.js',
  'js/ui/charts.js',
  'js/ui/timer.js',
  'js/ui/today.js',
  'js/ui/workout.js',
  'js/ui/weight.js',
  'js/ui/lifts.js',
  'js/ui/settings.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('liftlog-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Only same-origin GETs are served from the cache. api.github.com and every other origin go straight to the network.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request, { ignoreSearch: true }).then((hit) => hit ?? fetch(event.request)));
});
