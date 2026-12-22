// 온라인이면 항상 서버에 새 버전을 확인하고, 연결이 안 될 때만 보관본을 연다.
const PREFIX = "reptile-log-static-";
const CACHE = PREFIX + "v4";
const ASSETS = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-180.png"];

self.addEventListener("install", e => e.waitUntil(
  caches.open(CACHE)
    .then(c => c.addAll(ASSETS.map(url => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting())
));

// 같은 주소를 쓰는 다른 앱의 캐시는 건드리지 않는다.
self.addEventListener("activate", e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(e.request, { cache: "no-cache" });
      // 로그인 페이지 등으로 이동된 응답은 앱 화면으로 보관하지 않는다.
      if (r.ok && !r.redirected) {
        const copy = r.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {}));
      }
      return r;
    } catch (err) {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(e.request, { ignoreSearch: true })
        || (e.request.mode === "navigate" && await cache.match("./index.html"));
      if (hit) return hit;
      throw err;
    }
  })());
});
