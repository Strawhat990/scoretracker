const CACHE_NAME = "mba-tracker-shell-v5";
const SHELL_ROUTES = ["/", "/subjects", "/support"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL_ROUTES.map((route) => cache.add(route))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache authenticated API data or admin routes
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/admin")) {
    return;
  }

  // Immutable Next.js static chunks, fonts, and app icons: cache-first
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname === "/icon.png" ||
    url.pathname === "/apple-icon.png" ||
    url.pathname === "/favicon.ico" ||
    url.pathname === "/opengraph-image.png"
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === "basic") {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // Full document navigations for shell routes: network-first, cache fallback when offline
  const isDocNav = request.mode === "navigate" && !request.headers.get("RSC");
  if (isDocNav && SHELL_ROUTES.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const response = await fetch(request);
          const contentType = response.headers.get("content-type") || "";
          if (response.ok && response.type === "basic" && contentType.includes("text/html")) {
            cache.put(url.pathname, response.clone()).catch(() => {});
          }
          return response;
        } catch {
          const cached = await cache.match(url.pathname);
          if (cached) return cached;
          throw new Error("Offline and no cached shell available");
        }
      })
    );
  }
});
