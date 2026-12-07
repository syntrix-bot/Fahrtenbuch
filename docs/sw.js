// Service Worker: macht die App offline nutzbar.
// Strategie: Netzwerk zuerst (damit Updates sofort ankommen), sonst aus dem Cache.
const CACHE = 'fahrtenbuch-v7';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'split.js', 'sync.js', 'version.js', 'firebase-config.js', 'manifest.webmanifest',
  'vendor/firebase/firebase-app.js', 'vendor/firebase/firebase-auth.js', 'vendor/firebase/firebase-firestore.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  const isCheck = url.searchParams.has('check');
  // Beim Server nachfragen, ob es eine neuere Datei gibt (statt bis zu 10 Min. Browser-Cache).
  const request = event.request.mode === 'navigate' ? event.request : new Request(event.request, { cache: 'no-cache' });
  event.respondWith(
    fetch(request)
      .then((res) => {
        const copy = res.clone();
        if (res.ok && !isCheck) caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then((hit) => hit || caches.match('index.html'))),
  );
});
