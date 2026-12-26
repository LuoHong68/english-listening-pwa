/* 试点页专用 Service Worker（作用域 /pilot/）
 * - 外壳 / 数据：网络优先，失败回退缓存（避免 cache-first 拿到旧版 pilot.js）
 * - 音频：按 URL 缓存完整文件（音频元素会带 Range 头，不能直接缓存 206 响应；
 *   这里统一缓存完整 200 响应，收到 Range 请求时从缓存里切片返回 206），支持离线复听
 * - 激活后在后台逐个预热 5 句的音频（顺序请求，不并发轰炸网络）
 * - 独立缓存名，不与主站 elp-shell-v3 混用
 */
const VERSION = 'elp-pilot-v10';
const SHELL = [
  './',
  'index.html',
  'pilot.css?v=11',
  'pilot.js?v=11',
  'data.json',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('elp-pilot-') && k !== VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
    warmAll();   // 后台顺序预热，不阻塞激活
  })());
});

async function warmAll() {
  try {
    const cache = await caches.open(VERSION);
    const data = await (await fetch('data.json', { cache: 'no-store' })).json();
    const list = [];
    // 按句顺序预热：每句先整句（美/英）和中文，再该句的分段
    data.forEach(it => {
      list.push(`audio/us/${it.id}.mp3`, `audio/gb/${it.id}.mp3`, `audio/zh/${it.id}.mp3`);
      (it.chunks || []).forEach((_, i) => {
        list.push(`audio/us/${it.id}_c${i + 1}.mp3`, `audio/gb/${it.id}_c${i + 1}.mp3`);
      });
    });
    for (const rel of list) {
      const abs = new URL(rel, self.registration.scope).href;
      try {
        if (await cache.match(abs)) continue;
        const r = await fetch(abs);
        if (r && r.status === 200) await cache.put(abs, r);
      } catch (e) {}
    }
  } catch (e) {}
}

async function getAudio(absUrl) {
  const cache = await caches.open(VERSION);
  let res = await cache.match(absUrl);
  if (res) return res;
  const r = await fetch(absUrl);   // 不带 Range，拿完整 200 响应
  if (r && r.status === 200) {
    await cache.put(absUrl, r.clone());
    return r;
  }
  return r;
}

async function serveAudio(req, url) {
  const abs = url.origin + url.pathname;
  let res;
  try { res = await getAudio(abs); } catch (e) { return fetch(req); }
  if (!res) return fetch(req);
  if (res.status !== 200) return res;
  const range = req.headers.get('range');
  if (!range) return res;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return res;
  const buf = await res.arrayBuffer();
  const total = buf.byteLength;
  let start = m[1] ? parseInt(m[1], 10) : 0;
  let end = m[2] ? parseInt(m[2], 10) : total - 1;
  if (!m[1] && m[2]) { start = Math.max(0, total - parseInt(m[2], 10)); end = total - 1; }
  if (start >= total) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
  }
  end = Math.min(end, total - 1);
  const chunk = buf.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(chunk.byteLength),
    },
  });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.includes('/pilot/')) return;

  // 音频：按 URL 缓存，支持 Range 请求
  if (url.pathname.includes('/pilot/audio/')) {
    event.respondWith(serveAudio(req, url));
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
