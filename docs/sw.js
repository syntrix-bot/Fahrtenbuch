// Service Worker: macht die App offline nutzbar.
// Strategie: Netzwerk zuerst (damit Updates sofort ankommen), sonst aus dem Cache.
const CACHE = 'fahrtenbuch-v10';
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
  event.respondWith(
    fresh(event.request, url)
      .then((res) => {
        const copy = res.clone();
        if (res.ok && !isCheck) caches.open(CACHE).then((c) => c.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then((hit) => hit || caches.match('index.html'))),
  );
});

// Eigene Dateien immer frisch vom Server holen. GitHub Pages hält Dateien bis zu 10 Minuten in
// seinem Zwischenspeicher (CDN) – ein eindeutiger Anhang an der Adresse umgeht das.
// Die großen Firebase-Dateien ändern sich nie und kommen normal (aber nachgefragt) vom Server.
async function fresh(request, url) {
  if (url.pathname.includes('/vendor/')) return fetch(new Request(request, { cache: 'no-cache' }));
  const busted = new URL(url);
  busted.searchParams.set('_', Date.now().toString(36));
  const res = await fetch(busted, { cache: 'no-store', credentials: 'same-origin' });
  if (res.redirected || !res.ok) {
    // Sicherheitsnetz: dann ganz normal laden
    return fetch(request.mode === 'navigate' ? request : new Request(request, { cache: 'no-cache' }));
  }
  return res;
}
