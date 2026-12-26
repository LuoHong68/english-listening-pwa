/* 试点页专用 Service Worker（作用域 /pilot/）
 * - 外壳 / 数据：网络优先，失败回退缓存（避免 cache-first 拿到旧版 pilot.js）
 * - 音频：cache-first，播放过的才缓存（支持离线复听）
 * - 独立缓存名，不与主站 elp-shell-v3 混用
 */
const VERSION = 'elp-pilot-v9';
const SHELL = [
  './',
  'index.html',
  'pilot.css?v=10',
  'pilot.js?v=10',
  'data.json',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k.startsWith('elp-pilot-') && k !== VERSION).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.includes('/pilot/')) return;

  // 音频：cache-first，按需写入缓存
  if (url.pathname.includes('/pilot/audio/')) {
    event.respondWith(
      caches.match(req).then(hit => {
        if (hit) return hit;
        return fetch(req).then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then(cache => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // 页面、数据、脚本、样式：网络优先，失败回退缓存
  event.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then(cache => cache.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req).then(hit => hit || caches.match('index.html')))
  );
});
