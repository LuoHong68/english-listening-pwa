/* 试点页专用 Service Worker（作用域 /pilot/）
 * - 外壳 / 数据：网络优先，失败回退缓存（避免 cache-first 拿到旧版 pilot.js）
 * - 音频：cache-first，播放过的才缓存（支持离线复听）
 * - 独立缓存名，不与主站 elp-shell-v3 混用
 */
const VERSION = 'elp-pilot-v8';
const SHELL = [
  './',
  'index.html',
  'pilot.css?v=9',
  'pilot.js?v=9',
  'data.json',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(SHELL);
    // 试点音频总量不到 1MB：安装时把 5 句的美/英/分段/中文音频全部预缓存，点播放即出声
    try {
      const data = await (await fetch('data.json')).json();
      const urls = [];
      data.forEach(it => {
        ['us', 'gb'].forEach(acc => {
          urls.push(`audio/${acc}/${it.id}.mp3`);
          (it.chunks || []).forEach((_, i) => urls.push(`audio/${acc}/${it.id}_c${i + 1}.mp3`));
        });
        urls.push(`audio/zh/${it.id}.mp3`);
      });
      await Promise.all(urls.map(u => cache.add(u).catch(() => {})));
    } catch (e) {}
    await self.skipWaiting();
  })());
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
