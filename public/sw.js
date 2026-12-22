const CACHE_NAME = "mba-tracker-shell-v9";
const PRECACHE_ROUTES = ["/"];
const SHELL_ROUTES = ["/", "/subjects", "/support", "/recover"];
const MAX_STATIC_ASSETS = 120;

function extractStaticAssetUrls(html) {
  const urls = new Set();
  const re = /(?:src|href)=["'](\/_next\/static\/[^"'\s>]+)["']/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    urls.add(match[1]);
  }
  return Array.from(urls);
}

async function warmHtmlStaticAssets(cache, html) {
  const assets = extractStaticAssetUrls(html).slice(0, 40);
  await Promise.allSettled(
    assets.map(async (assetUrl) => {
      const existing = await cache.match(assetUrl);
      if (existing) return;
      const res = await fetch(assetUrl);
      if (res && res.ok && res.type === "basic") {
        await cache.put(assetUrl, res.clone());
      }
    })
  );
}

async function trimStaticCache(cache) {
  const keys = await cache.keys();
  const staticKeys = keys.filter((req) => new URL(req.url).pathname.startsWith("/_next/static/"));
  if (staticKeys.length <= MAX_STATIC_ASSETS) return;
  const excess = staticKeys.length - MAX_STATIC_ASSETS;
  await Promise.all(staticKeys.slice(0, excess).map((req) => cache.delete(req)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(PRECACHE_ROUTES.map((route) => cache.add(route))))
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

  // Never cache authenticated API data, Firebase Auth handler proxy, or admin routes
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/__/auth/")
  ) {
    return;
  }

  // Immutable content-hashed Next.js static chunks: cache-first with bounded LRU pruning
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === "basic") {
          await cache.put(request, response.clone()).catch(() => {});
          void trimStaticCache(cache).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // Mutable app icons and OG image: stale-while-revalidate
  if (
    url.pathname === "/icon.png" ||
    url.pathname === "/apple-icon.png" ||
    url.pathname === "/favicon.ico" ||
    url.pathname === "/opengraph-image.png"
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === "basic") {
              cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(networkFetch);
          return cached;
        }
        const live = await networkFetch;
        if (live) return live;
        return new Response(null, { status: 504 });
      })
    );
    return;
  }

  // Full document navigations for shell routes: network-first, cache fallback + static asset warm
  const isDocNav = request.mode === "navigate" && !request.headers.get("RSC");
  if (isDocNav && SHELL_ROUTES.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const response = await fetch(request);
          const contentType = response.headers.get("content-type") || "";
          if (
            response.ok &&
            response.type === "basic" &&
            !url.search &&
            contentType.includes("text/html")
          ) {
            const copy = response.clone();
            event.waitUntil(
              cache
                .put(url.pathname, response.clone())
                .then(() => copy.text())
                .then((html) => warmHtmlStaticAssets(cache, html))
                .catch(() => {})
            );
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
