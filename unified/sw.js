/* M1 本地统一应用 Service Worker（独立缓存，不与旧应用 elp-* 混用）
 * - 外壳/数据：网络优先，失败回退缓存
 * - 音频：完整 200 响应缓存（audio cache）；带 Range 请求从缓存切片返回 206
 * - 仅美音 + 中文音频；无英音
 */
const SHELL_CACHE = 'm1-unified-shell-v5';
const AUDIO_CACHE = 'm1-unified-audio-v1';
const SHELL = [
  './',
  'index.html',
  'app.css?v=5',
  'core-logic.js?v=5',
  'radio-logic.js?v=5',
  'dictation-logic.js?v=5',
  'app.js?v=5',
  'data/stage1.json',
  'data/stage2.json',
  'data/stage3.json',
  'data/stage4.json',
  'data/resources.json',
  'data/resources_s23.json',
  'data/resources_s4.json',
  'data/samples.json',
  'manifest.webmanifest',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('m1-unified-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function getAudio(absUrl) {
  const cache = await caches.open(AUDIO_CACHE);
  let res = await cache.match(absUrl);
  if (res) return res;
  const r = await fetch(absUrl, { cache: 'no-store' });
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
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;

  if (url.pathname.startsWith(scope.pathname + 'audio/')) {
    event.respondWith(serveAudio(req, url));
    return;
  }

  event.respondWith(
    fetch(req, { cache: 'no-store' }).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(SHELL_CACHE).then(cache => cache.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req).then(hit => hit || caches.match(new URL('index.html', scope).href)))
  );
});
