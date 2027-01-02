// Bora Correr IBR — PWA (app instalável grátis, Android e iPhone)
const CACHE = 'bora-correr-ibr-v1';
const ESSENCIAIS = ['/', '/manifest.webmanifest', '/icone-192.png', '/icone-512.png', '/logo-sem-fundo.png', '/corredores-sem-fundo.webp'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ESSENCIAIS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return; // dados sempre ao vivo
  if (url.pathname === '/biblia.json') { // texto grande: usa cache e atualiza por trás
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const emCache = await c.match(e.request);
      const rede = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => emCache);
      return emCache || rede;
    }));
    return;
  }
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/'))));
});
