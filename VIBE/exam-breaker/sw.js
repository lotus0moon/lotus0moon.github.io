/* EXAM BREAKER service worker
 * 目标：让 Edge/Chromium 满足 PWA 安装条件，并为已访问过的资源做离线兜底。
 * 策略：导航 network-first（离线回退缓存的 index.html），静态资源 stale-while-revalidate。
 * 发布：改动资源后把 VERSION 加一，activate 时会清掉旧缓存。
 */
const VERSION = 'eb-v3';
const CACHE = `exam-breaker-${VERSION}`;
const SHELL = ['./index.html', './manifest.webmanifest', './favicon.png', './icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 版本探针必须直连网络：一旦进缓存就永远发现不了新构建。
  if (url.pathname.endsWith('/version.json')) return;

  // 天梯 API 必须直连：缓存会让登录态/榜单停在旧快照。
  if (url.pathname.includes('/api/')) return;

  // 页面导航：先网络，失败时回退到缓存的应用壳。
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match('./index.html'))),
    );
    return;
  }

  // 其它同源 GET：先给缓存，后台更新。
  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => hit);
      return hit || network;
    }),
  );
});