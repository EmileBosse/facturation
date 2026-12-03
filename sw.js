/* ============================================================
   Service Worker : un script qui tourne en arrière-plan et
   intercepte les requêtes réseau. C'est lui qui permet à la
   PWA de fonctionner hors ligne.

   Change le numéro de version quand tu modifies les fichiers,
   sinon l'ancienne version restera en cache.

   Règles (doc/architecture.md §8.5) :
   - jamais d'interception des requêtes vers une autre origine
     (Auth, l'API), sauf les deux bibliothèques du CDN ;
   - jamais d'interception des requêtes autres que GET ;
   - config.js en réseau d'abord (les adresses peuvent changer).
   ============================================================ */
const CACHE = 'facture-plus-v8';

const CDN = [
  'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'
];

const FICHIERS = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './session.js',
  './app.js',
  './icon.svg',
  './icon-maskable.svg',
  './manifest.json',
  ...CDN
];

// 1) INSTALL : on met tous les fichiers en cache.
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FICHIERS))
  );
  self.skipWaiting(); // active immédiatement la nouvelle version
});

// 2) ACTIVATE : on supprime les vieux caches.
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((cles) =>
      Promise.all(cles.filter((c) => c !== CACHE).map((c) => caches.delete(c)))
    )
  );
  self.clients.claim();
});

/** Cache d'abord, réseau ensuite. */
function cacheDAbord(requete) {
  return caches.match(requete).then((reponse) => reponse || fetch(requete));
}

/** Réseau d'abord (et mise à jour du cache), cache si hors ligne. */
function reseauDAbord(requete) {
  return fetch(requete)
    .then((reponse) => {
      if (reponse.ok) {
        const copie = reponse.clone();
        caches.open(CACHE).then((cache) => cache.put(requete, copie));
      }
      return reponse;
    })
    .catch(() => caches.match(requete).then((reponse) => reponse || Response.error()));
}

// 3) FETCH
self.addEventListener('fetch', (e) => {
  const requete = e.request;

  // Non-GET (connexion, envois à l'API) : le navigateur s'en occupe, sans nous.
  if (requete.method !== 'GET') return;

  const url = new URL(requete.url);

  // Autre origine : seulement les deux bibliothèques du CDN. Auth et l'API passent tout droit.
  if (url.origin !== self.location.origin) {
    if (CDN.includes(requete.url)) e.respondWith(cacheDAbord(requete));
    return;
  }

  if (url.pathname.endsWith('/config.js')) {
    e.respondWith(reseauDAbord(requete));
    return;
  }

  e.respondWith(cacheDAbord(requete));
});
