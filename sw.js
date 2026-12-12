/* Guarda la app en el teléfono para que abra sin señal */
const V = 'inv-v12';
const SHELL = ['./', 'index.html', 'app.js', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== 'inv-fotos').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                       // el servidor (POST) nunca se guarda
  const url = new URL(req.url);
  if (url.hostname === 'drive.google.com' && url.pathname === '/thumbnail') {
    // fotos: primero la copia del teléfono, así se ven sin señal
    e.respondWith(caches.open('inv-fotos').then(async c => {
      const hit = await c.match(req); if (hit) return hit;
      try { const r = await fetch(req); if (r && (r.ok || r.type === 'opaque')) c.put(req, r.clone()); return r; }
      catch { return Response.error(); }
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  // app: intenta la versión nueva (máx. 4 s); si no hay señal, usa la guardada
  e.respondWith((async () => {
    const c = await caches.open(V);
    const net = fetch(req, { cache: 'no-store' }).then(r => { if (r && r.ok) c.put(req, r.clone()); return r; });
    const timeout = new Promise(res => setTimeout(res, 4000));
    try {
      const r = await Promise.race([net, timeout]);
      if (r) return r;
    } catch {}
    const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await c.match('index.html') : null);
    if (hit) { net.catch(() => {}); return hit; }
    return net;
  })());
});
