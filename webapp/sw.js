// Tessero web, parte offline.
//
// Due regole, nessuna magia:
//  - il guscio (pagina, stile, codice, librerie, catalogo negozi) viene messo
//    da parte all'installazione: senza rete la pagina si apre comunque;
//  - tutto il resto dello stesso sito (i loghi, soprattutto) finisce in cache
//    la prima volta che lo si vede, e dopo si legge da la'.
// Le chiamate a Google (accesso e database) non si toccano: ci pensa Firestore,
// che tiene la sua copia locale delle carte e riallinea quando torna la rete.
const CACHE = 'tessero-web-3';

const GUSCIO = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'firebase-config.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'data/retailers.json',
  'vendor/firebase-app.js',
  'vendor/firebase-auth.js',
  'vendor/firebase-firestore.js',
  'vendor/jsbarcode.js',
  'vendor/qrcode.js',
  'vendor/zxing.js',
  'vendor/zxing-library.js',
  'vendor/ts-custom-error.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // Uno per uno: se un file manca, gli altri entrano comunque in cache.
    await Promise.all(GUSCIO.map((u) => c.add(new Request(u, { cache: 'reload' }))
      .catch((err) => console.warn('sw: salto', u, err))));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const nomi = await caches.keys();
    await Promise.all(nomi.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Google, Firestore e compagnia: nessuna intromissione.
  if (url.origin !== self.location.origin) return;

  // Navigazione: se la rete non c'e', si apre la pagina messa da parte.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        return await fetch(req);
      } catch (err) {
        const c = await caches.open(CACHE);
        return (await c.match('index.html')) || (await c.match('./')) || Response.error();
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const salvata = await c.match(req, { ignoreSearch: true });
    if (salvata) {
      // Si risponde subito con la copia e si ricontrolla in sottofondo.
      fetch(req).then((r) => {
        if (r && r.ok) c.put(req, r.clone());
      }).catch(() => {});
      return salvata;
    }
    try {
      const r = await fetch(req);
      if (r && r.ok) c.put(req, r.clone());
      return r;
    } catch (err) {
      return Response.error();
    }
  })());
});
