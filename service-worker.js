const CACHE_NAME = "dysreader-v2";
const ASSETS = [
  "/",
  "/index.html",
  "/assets/styles.css",
  "/dysreader.png",
  "/Le-Petit-Prince.epub"
];

// Installation & Caching des ressources
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS);
    }).then(() => self.skipWaiting())
  );
});

// Nettoyage des anciens caches
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Stratégie d'interception (Network with Cache Fallback)
self.addEventListener("fetch", (e) => {
  e.respondWith(
    fetch(e.request).then((response) => {
      // Met à jour le cache dynamiquement avec la réponse réseau fraîche
      const responseClone = response.clone();
      caches.open(CACHE_NAME).then((cache) => {
        cache.put(e.request, responseClone);
      });
      return response;
    }).catch(() => {
      // Si réseau coupé (Offline), renvoie la ressource du cache
      return caches.match(e.request);
    })
  );
});