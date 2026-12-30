/* M1 本地统一应用 Service Worker（独立缓存，不与旧应用 elp-* 混用）
 * - 外壳/数据：缓存优先 + 后台静默更新（stale-while-revalidate）；无缓存时联网并写入，离线回退缓存
 * - 音频：完整 200 响应缓存（audio cache，缓存优先）；带 Range 请求从缓存切片返回 206
 * - 仅美音 Emma + 中文晓晓音频；无英音
 */
const SHELL_CACHE = 'm1-unified-shell-v6';
const AUDIO_CACHE = 'm1-unified-audio-v1';
const SHELL = [
  './',
  'index.html',
  'app.css?v=6',
  'core-logic.js?v=6',
  'radio-logic.js?v=6',
  'dictation-logic.js?v=6',
  'app.js?v=6',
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

function shellCacheKey(req, scope) {
  if (req.mode === 'navigate') return new URL('./', scope).href;
  return req;
}

async function serveShell(req, event, scope) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(req, { ignoreSearch: true });
  const key = shellCacheKey(req, scope);
  const revalidate = fetch(req, { cache: 'no-store' }).then(res => {
    if (res && res.ok) return cache.put(key, res.clone()).then(() => res);
    return res;
  });
  if (cached) {
    // 先返回本地缓存；后台静默拉取最新文件更新缓存，下次打开生效
    event.waitUntil(revalidate.catch(() => {}));
    return cached;
  }
  try {
    return await revalidate;
  } catch (e) {
    const fallback = await cache.match(new URL('index.html', scope).href, { ignoreSearch: true })
      || await cache.match(new URL('./', scope).href, { ignoreSearch: true });
    if (fallback) return fallback;
    throw e;
  }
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

  event.respondWith(serveShell(req, event, scope.href));
});
