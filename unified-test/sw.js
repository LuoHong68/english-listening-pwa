/* M1 统一应用 Service Worker（独立缓存，不与旧应用 elp-* 混用）
 * - 页面外壳：缓存优先（纯本地返回，不做后台重验证，避免慢网重复下载拖慢手机）
 * - 课程数据：独立持久缓存 m1-unified-data-v1（首次用到时联网并写入；以后直接读本地；升级不丢）
 * - 音频：独立缓存 m1-unified-audio-v1（缓存优先；带 Range 请求从缓存切片返回 206）
 * - 仅美音 Emma + 中文晓晓音频；无英音
 */
const SHELL_CACHE = 'm1-unified-test-shell-v25';
const DATA_CACHE = 'm1-unified-test-data-v1';
const AUDIO_CACHE = 'm1-unified-test-audio-v1';
// 安装时只预缓存很小的页面外壳与阶段摘要；课程数据首次用到时按需缓存
const SHELL = [
  './',
  'index.html',
  'app.css?v=25',
  'core-logic.js?v=25',
  'radio-logic.js?v=25',
  'dictation-logic.js?v=25',
  'app.js?v=25',
  'data/stages_summary.json',
  'data/samples.json',
  'data/resources.json',
  'data/stage1.json',
  'manifest.webmanifest',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // 必须全部核心文件成功写入后才安装完成；使用 no-store 避免升级时吃到旧 HTML/JS 的 HTTP 缓存
    const fetched = await Promise.all(SHELL.map(async u => {
      const res = await fetch(u, { cache: 'no-store' });
      if (!res || !res.ok) throw new Error('shell fetch failed: ' + u);
      return [u, res];
    }));
    for (const [u, res] of fetched) await cache.put(u, res);
    await self.skipWaiting();
  })());
});

async function migrateDataFromShells(keys) {
  const dataCache = await caches.open(DATA_CACHE);
  const existing = new Set((await dataCache.keys()).map(r => r.url));
  for (const k of keys) {
    if (!k.startsWith('m1-unified-test-shell-') || k === SHELL_CACHE) continue;
    try {
      const old = await caches.open(k);
      const reqs = await old.keys();
      for (const req of reqs) {
        if (req.url.indexOf('/data/') < 0 || existing.has(req.url)) continue;
        const res = await old.match(req);
        if (res && res.ok) { await dataCache.put(req, res.clone()); existing.add(req.url); }
      }
    } catch (e) {}
  }
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    let complete = false;
    try {
      const cur = await caches.open(SHELL_CACHE);
      const checks = await Promise.all(SHELL.map(u => cur.match(u, { ignoreSearch: true }).then(x => !!x)));
      complete = checks.every(Boolean);
    } catch (e) { complete = false; }
    if (complete) {
      try { await migrateDataFromShells(keys); } catch (e) {}
      await Promise.all(keys.filter(k => k.startsWith('m1-unified-test-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k)));
    }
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

async function serveShell(req, scope) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const res = await fetch(req, { cache: 'no-store' });
    if (res && res.ok) {
      const key = shellCacheKey(req, scope);
      cache.put(key, res.clone()).catch(() => {});
    }
    return res;
  } catch (e) {
    if (req.mode === 'navigate') {
      const fb = await cache.match(new URL('index.html', scope).href, { ignoreSearch: true })
        || await cache.match(new URL('./', scope).href, { ignoreSearch: true });
      if (fb) return fb;
    }
    throw e;
  }
}

async function serveData(req) {
  const cache = await caches.open(DATA_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  // 首页必需数据（stage1/resources/summary/samples）也预热在外壳缓存里：优先返回，保证秒开且可离线
  const shell = await caches.open(SHELL_CACHE);
  const sh = await shell.match(req, { ignoreSearch: true });
  if (sh) return sh;
  const res = await fetch(req, { cache: 'no-store' });
  if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const prodAudioPath = new URL('../unified/audio/', scope.href).pathname;
  if (!url.pathname.startsWith(scope.pathname) && !url.pathname.startsWith(prodAudioPath)) return;
  if (url.pathname.startsWith(scope.pathname + 'audio/') || url.pathname.startsWith(prodAudioPath)) {
    event.respondWith(serveAudio(req, url));
    return;
  }
  if (url.pathname.startsWith(scope.pathname + 'data/')) {
    event.respondWith(serveData(req));
    return;
  }
  event.respondWith(serveShell(req, scope.href));
});
