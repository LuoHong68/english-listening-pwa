(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));

/* ---------- 持久化：IndexedDB，失败退回 localStorage ---------- */
const DB_NAME = 'elp_pilot_v1', STORE = 'records', LS_KEY = 'elp_pilot_records_v1';
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((res, rej) => {
    if (!('indexedDB' in window)) return rej(new Error('no indexedDB'));
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbPromise;
}
async function idbPut(obj) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(obj);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}
async function idbAll() {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readonly');
    const rq = tx.objectStore(STORE).getAll();
    rq.onsuccess = () => res(rq.result || []);
    rq.onerror = () => rej(rq.error);
  });
}
function lsAll() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (e) { return []; } }
function lsPut(obj) {
  const all = lsAll().filter(x => x.id !== obj.id);
  all.push(obj);
  try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (e) {}
}
async function storePut(obj) { try { await idbPut(obj); } catch (e) { lsPut(obj); } }
async function storeAll() { try { return await idbAll(); } catch (e) { return lsAll(); } }

/* ---------- 状态 ---------- */
const S = { idx: 0, accent: 'us', items: [] };
let cur = null;            // 当前句的状态
const MEM = {};            // 本次会话内的记录缓存（同步恢复用）
let audio = new Audio();   // 主播放器
let recAudio = new Audio();
let playToken = 0;
let recorder = null, recStream = null, recChunks = [], recStart = 0;

function freshState() {
  return { listen: null, listenIndependent: null, hints: [], retest: null, speak: null, plays: 0, recUrl: null };
}

/* ---------- 音频：本机 Blob 缓存（预取后播放零等待） ---------- */
const BLOBS = {};          // 路径 -> blob: URL
const BLOB_LOADING = {};
let blobQueue = [];
let blobBusy = 0;
const BLOB_CONCURRENCY = 8;
function allAudioPaths(acc) {
  const other = acc === 'us' ? 'gb' : 'us';
  const out = [];
  S.items.forEach(it => {
    out.push(`audio/${acc}/${it.id}.mp3`, `audio/zh/${it.id}.mp3`);
    (it.chunks || []).forEach((_, i) => out.push(`audio/${acc}/${it.id}_c${i + 1}.mp3`));
    out.push(`audio/${other}/${it.id}.mp3`);
    (it.chunks || []).forEach((_, i) => out.push(`audio/${other}/${it.id}_c${i + 1}.mp3`));
  });
  return out;
}
function updateAudioState() {
  const el = document.getElementById('audioState');
  if (!el || !S.items.length) return;
  const paths = allAudioPaths(S.accent);
  let done = 0;
  paths.forEach(p => { if (BLOBS[p]) done++; });
  const total = paths.length;
  if (done >= total) { el.textContent = '音频已就绪（可离线）'; el.className = 'note ok'; }
  else if (blobQueue.length === 0 && blobBusy === 0) { el.textContent = `音频已缓存 ${done}/${total}（其余需要联网）`; el.className = 'note warn'; }
  else { el.textContent = `音频预载中 ${done}/${total}`; el.className = 'note'; }
}
function loadBlob(path) {
  if (BLOBS[path]) return Promise.resolve(BLOBS[path]);
  if (BLOB_LOADING[path]) return BLOB_LOADING[path];
  BLOB_LOADING[path] = fetch(path).then(r => {
    if (!r.ok) throw new Error('http ' + r.status);
    return r.blob();
  }).then(b => {
    const u = URL.createObjectURL(b);
    BLOBS[path] = u;
    delete BLOB_LOADING[path];
    return u;
  }).catch(() => { delete BLOB_LOADING[path]; return null; });
  return BLOB_LOADING[path];
}
function pumpBlobs() {
  while (blobBusy < BLOB_CONCURRENCY && blobQueue.length) {
    const path = blobQueue.shift();
    blobBusy++;
    loadBlob(path).finally(() => { blobBusy--; updateAudioState(); pumpBlobs(); });
  }
}
function enqueueBlob(path) {
  if (!path || BLOBS[path] || BLOB_LOADING[path] || blobQueue.indexOf(path) >= 0) return;
  blobQueue.push(path);
  pumpBlobs();
}
// 预取顺序：当前句整句 → 全部整句+中文（随身听用）→ 当前句分段 → 其余分段 → 另一音色
function prefetchAudio() {
  const cur = S.items[S.idx];
  if (!cur) return;
  const acc = S.accent, other = acc === 'us' ? 'gb' : 'us';
  enqueueBlob(`audio/${acc}/${cur.id}.mp3`);
  S.items.forEach(it => { enqueueBlob(`audio/${acc}/${it.id}.mp3`); enqueueBlob(`audio/zh/${it.id}.mp3`); });
  (cur.chunks || []).forEach((_, i) => enqueueBlob(`audio/${acc}/${cur.id}_c${i + 1}.mp3`));
  S.items.forEach(it => (it.chunks || []).forEach((_, i) => enqueueBlob(`audio/${acc}/${it.id}_c${i + 1}.mp3`)));
  S.items.forEach(it => {
    enqueueBlob(`audio/${other}/${it.id}.mp3`);
    (it.chunks || []).forEach((_, i) => enqueueBlob(`audio/${other}/${it.id}_c${i + 1}.mp3`));
  });
  updateAudioState();
}
function audioSrcFor(path) {
  if (BLOBS[path]) return BLOBS[path];
  enqueueBlob(path);
  return path;
}
function stopAudio() {
  playToken++;
  audio.onended = null;
  try { audio.pause(); audio.currentTime = 0; } catch (e) {}
}
function playNormal(rate) {
  if (!cur) return;
  stopAudio();
  const token = ++playToken;
  const item = S.items[S.idx];
  audio.src = audioSrcFor(`audio/${S.accent}/${item.id}.mp3`);
  audio.playbackRate = rate || 1;
  cur.plays = (cur.plays || 0) + 1;
  audio.play().catch(() => {});
  return token;
}
function playChunks() {
  if (!cur) return;
  stopAudio();
  const token = ++playToken;
  const item = S.items[S.idx];
  const chunks = item.chunks || [];
  let i = 0;
  const next = () => {
    if (token !== playToken || i >= chunks.length) { audio.onended = null; return; }
    const idx = i; i++;
    audio.src = audioSrcFor(`audio/${S.accent}/${item.id}_c${idx + 1}.mp3`);
    audio.playbackRate = 1;
    audio.onended = () => { if (token === playToken) next(); };
    audio.play().catch(() => { if (token === playToken) next(); });
  };
  if (!chunks.length) { playNormal(1); return; }
  next();
}
function playOriginalThenMine() {
  if (!cur || !cur.recUrl) return;
  stopAudio();
  const token = ++playToken;
  const item = S.items[S.idx];
  audio.src = audioSrcFor(`audio/${S.accent}/${item.id}.mp3`);
  audio.playbackRate = 1;
  audio.onended = () => {
    if (token !== playToken) return;
    recAudio.src = cur.recUrl;
    recAudio.play().catch(() => {});
  };
  audio.play().catch(() => {});
}

/* ---------- 录音 ---------- */
async function startRec() {
  const note = $('#recNote');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    note.textContent = '当前环境不支持麦克风录音（需要 HTTPS 或 localhost）。';
    note.className = 'note bad';
    return;
  }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    recorder = new MediaRecorder(recStream);
    recorder.ondataavailable = e => { if (e.data && e.data.size) recChunks.push(e.data); };
    recorder.onstop = () => {
      if (recStream) recStream.getTracks().forEach(t => t.stop());
      recStream = null;
      const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
      if (cur && blob.size > 0) {
        if (cur.recUrl) { try { URL.revokeObjectURL(cur.recUrl); } catch (e) {} }
        cur.recUrl = URL.createObjectURL(blob);
        $('#playMineBtn').disabled = false;
        $('#compareBtn').disabled = false;
      }
      const sec = Math.max(0.1, (Date.now() - recStart) / 1000);
      note.textContent = `录音完成（${sec.toFixed(1)} 秒），可以听自己的录音并与原声对比。`;
      note.className = 'note ok';
      $('#recBtn').textContent = '🎙 重新录音';
      $('#recBtn').classList.remove('recording');
    };
    recStart = Date.now();
    recorder.start();
    $('#recBtn').textContent = '⏹ 停止录音';
    $('#recBtn').classList.add('recording');
    note.textContent = '录音中… 对着手机读出这句话，说完点「停止录音」。';
    note.className = 'note';
  } catch (e) {
    note.textContent = '无法使用麦克风：' + (e && e.name === 'NotAllowedError' ? '请允许浏览器访问麦克风' : (e.message || e));
    note.className = 'note bad';
  }
}
function stopRec() {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
}

/* ---------- 渲染 ---------- */
function renderItem() {
  const item = S.items[S.idx];
  if (!item) return;
  cur = freshState();
  stopAudio();
  recAudio.pause();

  $('#idxText').textContent = `${S.idx + 1} / ${S.items.length}`;
  $('#catText').textContent = item.category || '';
  $('#enText').textContent = item.text;
  $('#zhText').textContent = item.zh || '';
  $('#tipBox').textContent = item.tip || '';
  $('#textBox').hidden = true;
  $('#hintBox').hidden = true;
  $('#tipBox').hidden = true;
  $('#hintBox').innerHTML = '';
  $('#retestRow').hidden = true;
  $('#retestNote').textContent = '';
  $('#listenNote').textContent = '';
  $('#recNote').textContent = '';
  $('#recBtn').textContent = '🎙 开始录音';
  $('#recBtn').classList.remove('recording');
  $('#playMineBtn').disabled = true;
  $('#compareBtn').disabled = true;
  $('#prevBtn').disabled = S.idx === 0;
  $('#nextBtn').disabled = S.idx === S.items.length - 1;
  $$('.state').forEach(b => b.classList.remove('on', 'ok', 'bad'));
  prefetchAudio();

  // 先同步恢复内存里的记录
  if (MEM[item.id]) applyRecord(MEM[item.id]);
  // 再异步从持久化存储恢复
  storeAll().then(all => {
    const rec = all.find(r => r.id === item.id);
    if (!rec) return;
    MEM[item.id] = rec;
    if (!cur.listen && !cur.hints.length && !cur.retest && !cur.speak) applyRecord(rec);
  }).catch(() => {});
  setTimeout(() => { syncNotes(); }, 0);
}

function applyRecord(rec) {
  cur.listen = rec.listen || null;
  cur.listenIndependent = rec.listenIndependent;
  cur.hints = (rec.hints || []).slice();
  cur.retest = rec.retest || null;
  cur.speak = rec.speak || null;
  cur.plays = rec.plays || 0;
  applyHintsUI();
  syncButtons();
  syncNotes();
}

function applyHintsUI() {
  const item = S.items[S.idx];
  const h = cur.hints;
  let lines = [];
  if (h.includes('scene')) lines.push('场景：' + item.sceneHint);
  if (h.includes('kw')) lines.push('关键词：' + (item.keywords || []).join(' / '));
  if (h.includes('chunk')) lines.push('语块：' + (item.chunks || []).join('  /  '));
  const hb = $('#hintBox');
  if (lines.length) { hb.innerHTML = lines.map(x => '<div>' + escapeHtml(x) + '</div>').join(''); hb.hidden = false; }
  else { hb.hidden = true; hb.innerHTML = ''; }

  const showEn = h.includes('en'), showZh = h.includes('zh');
  $('#textBox').hidden = !showEn;
  $('#enText').hidden = !showEn;
  $('#zhText').hidden = !showZh;
  $('#tipBox').hidden = !showZh;
}

function syncButtons() {
  $$('.state').forEach(b => b.classList.remove('on', 'ok', 'bad'));
  $$('[data-listen]').forEach(b => { if (b.dataset.listen === cur.listen) b.classList.add('on', 'ok'); });
  $$('[data-retest]').forEach(b => { if (b.dataset.retest === cur.retest) b.classList.add('on', cur.retest === 'pass' ? 'ok' : 'bad'); });
  $$('[data-speak]').forEach(b => { if (b.dataset.speak === cur.speak) b.classList.add('on', 'ok'); });
}

function syncNotes() {
  const ln = $('#listenNote');
  if (!cur.listen) ln.textContent = '';
  else {
    const map = { none: '没听懂', partial: '听懂一部分', full: '完全听懂' };
    ln.textContent = `已记录听力自评：${map[cur.listen]}（${cur.listenIndependent ? '无提示独立完成' : '借助了提示'}）`;
    ln.className = 'note ' + (cur.listen === 'full' ? 'ok' : cur.listen === 'none' ? 'bad' : '');
  }
  const rn = $('#retestNote');
  if (!cur.retest) rn.textContent = '';
  else {
    rn.textContent = cur.retest === 'pass' ? '无字幕复测：能听懂 ✓' : '无字幕复测：还不能 ✗';
    rn.className = 'note ' + (cur.retest === 'pass' ? 'ok' : 'bad');
  }
  const sn = $('#recNote');
  if (cur.speak) {
    const map = { cant: '说不出', unsure: '不太顺', indep: '独立说出' };
    if (!sn.textContent) sn.textContent = '';
    // 口语自评展示在 record 面板；此处保持录音提示
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------- 保存 ---------- */
let saveTimer = null;
function saveCur(immediate) {
  if (!cur) return;
  const item = S.items[S.idx];
  const rec = {
    id: item.id, text: item.text, zh: item.zh, category: item.category,
    listen: cur.listen, listenIndependent: cur.listenIndependent,
    hints: cur.hints.slice(), retest: cur.retest, speak: cur.speak,
    plays: cur.plays || 0, updatedAt: new Date().toISOString()
  };
  MEM[item.id] = rec;
  if (immediate) { storePut(rec); return; }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storePut(rec), 300);
}

/* ---------- 提示按钮 ---------- */
function addHint(name) {
  if (!cur.hints.includes(name)) cur.hints.push(name);
  applyHintsUI();
  saveCur();
}
function bindEvents() {
  $('#playBtn').addEventListener('click', () => { playNormal(1); });

  $('#slowBtn').addEventListener('click', () => { addHint('slow'); playNormal(0.8); });

  $('#chunkBtn').addEventListener('click', () => { addHint('chunk'); playChunks(); });

  $('#sceneBtn').addEventListener('click', () => { addHint('scene'); });
  $('#kwBtn').addEventListener('click', () => { addHint('kw'); });
  $('#enBtn').addEventListener('click', () => { addHint('en'); });
  $('#zhBtn').addEventListener('click', () => { addHint('zh'); });

  $$('[data-listen]').forEach(b => b.addEventListener('click', () => {
    if (!cur) return;
    cur.listen = b.dataset.listen;
    cur.listenIndependent = cur.hints.length === 0;
    syncButtons(); syncNotes(); saveCur(true);
  }));

  $('#retestBtn').addEventListener('click', () => {
    if (!cur) return;
    // 隐藏所有文字提示，正常语速播放，然后让用户判断
    $('#textBox').hidden = true;
    $('#hintBox').hidden = true;
    $('#tipBox').hidden = true;
    $('#retestRow').hidden = false;
    playNormal(1);
  });
  $$('[data-retest]').forEach(b => b.addEventListener('click', () => {
    if (!cur) return;
    cur.retest = b.dataset.retest;
    $('#retestRow').hidden = true;
    syncButtons(); syncNotes(); saveCur(true);
  }));

  $$('[data-speak]').forEach(b => b.addEventListener('click', () => {
    if (!cur) return;
    cur.speak = b.dataset.speak;
    syncButtons(); saveCur(true);
  }));

  $('#recBtn').addEventListener('click', () => {
    if (recorder && recorder.state === 'recording') stopRec(); else startRec();
  });
  $('#playMineBtn').addEventListener('click', () => {
    if (!cur || !cur.recUrl) return;
    stopAudio();
    recAudio.src = cur.recUrl;
    recAudio.play().catch(() => {});
  });
  $('#playOrigBtn').addEventListener('click', () => { playNormal(1); });
  $('#compareBtn').addEventListener('click', () => { playOriginalThenMine(); });

  $('#prevBtn').addEventListener('click', () => go(-1));
  $('#nextBtn').addEventListener('click', () => go(1));

  $('#accentBtn').addEventListener('click', () => {
    S.accent = S.accent === 'us' ? 'gb' : 'us';
    $('#accentBtn').textContent = S.accent === 'us' ? '美音' : '英音';
    stopAudio();
    prefetchAudio();
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
    try { localStorage.setItem('elp_pilot_accent', S.accent); } catch (e) {}
  });

  $('#recordsBtn').addEventListener('click', openRecords);
  $('#closePanel').addEventListener('click', () => { $('#recordsPanel').hidden = true; });

  $('#exportBtn').addEventListener('click', async () => {
    const all = await allRecords();
    const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'pilot_records_' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    toast('已导出 ' + all.length + ' 条记录');
  });
  $('#importInput').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const arr = JSON.parse(await f.text());
      if (!Array.isArray(arr)) throw new Error('格式不对');
      for (const r of arr) { if (r && r.id) await storePut(r); }
      toast('已导入 ' + arr.length + ' 条记录');
      renderItem();
    } catch (err) { toast('导入失败：' + err.message); }
    e.target.value = '';
  });
}

function go(d) {
  const n = S.items.length;
  const ni = Math.min(n - 1, Math.max(0, S.idx + d));
  if (ni === S.idx) return;
  if (recorder && recorder.state === 'recording') stopRec();
  saveCur(true);
  S.idx = ni;
  renderItem();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._tm);
  t._tm = setTimeout(() => { t.hidden = true; }, 1800);
}

async function allRecords() {
  const all = (await storeAll()).slice();
  Object.values(MEM).forEach(r => {
    const i = all.findIndex(x => x.id === r.id);
    if (i >= 0) all[i] = r; else all.push(r);
  });
  return all;
}

async function openRecords() {
  const all = await allRecords();
  all.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const list = $('#recordsList');
  if (!all.length) { list.innerHTML = '<div class="rec-item">还没有记录。</div>'; }
  else {
    const lm = { none: '没听懂', partial: '部分听懂', full: '完全听懂' };
    const sm = { cant: '说不出', unsure: '不太顺', indep: '独立说出' };
    list.innerHTML = all.map(r => {
      const hints = (r.hints || []).join(',') || '无提示';
      const rt = r.retest ? (r.retest === 'pass' ? '复测✓' : '复测✗') : '未复测';
      return `<div class="rec-item"><div class="t">${escapeHtml(r.id)} · ${escapeHtml((r.text || '').slice(0, 40))}</div>` +
        `<div class="m">听力：${lm[r.listen] || '未评'}（${r.listenIndependent ? '独立' : '辅助'}） · ${rt} · 口语：${sm[r.speak] || '未评'} · 提示：${hints}</div></div>`;
    }).join('');
  }
  $('#recordsPanel').hidden = false;
}

/* ---------- 随身听（连续播放） ---------- */
const radioAudio = new Audio();
const R = { playing: false, idx: 0, mode: 'en_pause_en', pause: 0, rate: 1, enTimes: 2, enPauseTimes: 1, loop: true, token: 0, timer: null, resolveWait: null, resolvePlay: null, wake: null };

function radioStop() {
  R.playing = false;
  R.token++;
  try { radioAudio.pause(); radioAudio.onended = null; radioAudio.currentTime = 0; } catch (e) {}
  if (R.timer) { clearTimeout(R.timer); R.timer = null; }
  if (R.resolveWait) { const f = R.resolveWait; R.resolveWait = null; f(); }
  if (R.resolvePlay) { const f = R.resolvePlay; R.resolvePlay = null; f(); }
  if (R.wake) { try { R.wake.release(); } catch (e) {} R.wake = null; }
  const btn = $('#radioToggle');
  if (btn) btn.textContent = '▶ 开始';
}
function radioPlaySrc(src) {
  return new Promise(res => {
    if (!R.playing) return res();
    R.resolvePlay = res;
    const real = audioSrcFor(src);
    // 同一句重复播放时 src 不变：iOS Safari 不会自动重播，必须回到开头并 load()
    if (radioAudio.dataset.src === real) {
      try { radioAudio.currentTime = 0; } catch (e) {}
      try { radioAudio.load(); } catch (e) {}
    } else {
      radioAudio.dataset.src = real;
      radioAudio.src = real;
    }
    radioAudio.playbackRate = R.rate;
    radioAudio.onended = () => { R.resolvePlay = null; res(); };
    radioAudio.onerror = () => { R.resolvePlay = null; res(); };
    const p = radioAudio.play();
    if (p && p.catch) p.catch(() => { R.resolvePlay = null; res(); });
  });
}
function radioWait(ms) {
  return new Promise(res => {
    R.resolveWait = res;
    R.timer = setTimeout(() => { R.resolveWait = null; res(); }, ms);
  });
}
function radioRender() {
  const it = S.items[R.idx];
  if (!it) return;
  const modes = { en_pause_en: '英停英', en_zh_en: '英中英', zh_pause_en: '中停英' };
  const modeLabel = R.mode === 'en_zh_en' ? `英中英(英${R.enTimes}遍)`
    : (R.mode === 'en_pause_en' ? `英停英(英${R.enPauseTimes}遍)` : modes[R.mode]);
  $('#radioIdx').textContent = `${R.idx + 1} / ${S.items.length} · ${modeLabel} · ${R.rate}x · ${S.accent === 'us' ? '美音' : '英音'}`;
  $('#radioText').textContent = it.text;
  $('#radioZh').textContent = it.zh || '';
  $$('#radioModes .state').forEach(b => b.classList.toggle('on', b.dataset.rm === R.mode));
}
async function radioLoop() {
  const token = R.token;
  while (R.playing && token === R.token) {
    const it = S.items[R.idx];
    if (!it) break;
    radioRender();
    const en = `audio/${S.accent}/${it.id}.mp3`;
    const zh = `audio/zh/${it.id}.mp3`;
    const gap = R.pause === 0 ? 0 : 600;   // 句内切换间隔：0 秒时也不额外等待
    if (R.mode === 'en_pause_en') {
      const times = Math.max(1, R.enPauseTimes || 1);
      for (let k = 0; k < times; k++) {
        await radioPlaySrc(en); if (token !== R.token) return;
        if (k < times - 1) { await radioWait(gap); if (token !== R.token) return; }
      }
      await radioWait(R.pause * 1000); if (token !== R.token) return;
    } else if (R.mode === 'en_zh_en') {
      await radioPlaySrc(en); if (token !== R.token) return;
      await radioWait(gap); if (token !== R.token) return;
      await radioPlaySrc(zh); if (token !== R.token) return;
      if (R.enTimes >= 2) {
        await radioWait(gap); if (token !== R.token) return;
        await radioPlaySrc(en); if (token !== R.token) return;
      }
      await radioWait(R.pause * 1000); if (token !== R.token) return;
    } else {
      await radioPlaySrc(zh); if (token !== R.token) return;
      await radioWait(R.pause * 1000); if (token !== R.token) return;
      await radioPlaySrc(en); if (token !== R.token) return;
      await radioWait(R.pause * 500); if (token !== R.token) return;
    }
    if (token !== R.token) return;
    R.idx++;
    if (R.idx >= S.items.length) {
      if (R.loop) R.idx = 0;
      else { R.idx = S.items.length - 1; radioStop(); radioRender(); break; }
    }
  }
}
function radioStart() {
  if (R.playing) return;
  stopAudio();
  R.playing = true;
  R.token++;
  $('#radioToggle').textContent = '⏸ 暂停';
  if (navigator.wakeLock) {
    try { navigator.wakeLock.request('screen').then(w => { R.wake = w; }).catch(() => {}); } catch (e) {}
  }
  radioLoop();
}
function radioToggle() {
  if (R.playing) { radioStop(); } else { radioStart(); }
  radioRender();
}
function radioSavePrefs() {
  try {
    localStorage.setItem('elp_pilot_radio', JSON.stringify({
      pause: R.pause, rate: R.rate, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes, loop: R.loop
    }));
  } catch (e) {}
}
function radioLoadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('elp_pilot_radio') || '{}');
    if ([0, 1, 2, 4].indexOf(Number(p.pause)) >= 0) R.pause = Number(p.pause);
    if ([0.8, 1, 1.2].indexOf(Number(p.rate)) >= 0) R.rate = Number(p.rate);
    if ([1, 2].indexOf(Number(p.enTimes)) >= 0) R.enTimes = Number(p.enTimes);
    if ([1, 2, 3].indexOf(Number(p.enPauseTimes)) >= 0) R.enPauseTimes = Number(p.enPauseTimes);
    if (typeof p.loop === 'boolean') R.loop = p.loop;
  } catch (e) {}
}
function radioBind() {
  radioLoadPrefs();
  $('#radioPause').value = String(R.pause);
  $('#radioRate').value = String(R.rate);
  $('#radioEnTimes').value = String(R.enTimes);
  $('#radioEnPauseTimes').value = String(R.enPauseTimes);
  $('#radioLoop').checked = R.loop;
  $('#radioBtn').addEventListener('click', () => {
    $('#radioPanel').hidden = false;
    radioRender();
  });
  $('#closeRadio').addEventListener('click', () => { radioStop(); $('#radioPanel').hidden = true; });
  $('#radioToggle').addEventListener('click', radioToggle);
  $('#radioPrev').addEventListener('click', () => {
    R.idx = Math.max(0, R.idx - 1);
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  });
  $('#radioNext').addEventListener('click', () => {
    R.idx = Math.min(S.items.length - 1, R.idx + 1);
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  });
  $$('#radioModes .state').forEach(b => b.addEventListener('click', () => {
    R.mode = b.dataset.rm;
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $('#radioPause').addEventListener('change', e => {
    const v = Number(e.target.value);
    R.pause = ([0, 1, 2, 4].indexOf(v) >= 0) ? v : 1;
    radioSavePrefs(); radioRender();
  });
  $('#radioRate').addEventListener('change', e => {
    R.rate = Number(e.target.value) || 1;
    try { radioAudio.playbackRate = R.rate; } catch (err) {}
    radioSavePrefs(); radioRender();
  });
  $('#radioEnTimes').addEventListener('change', e => {
    R.enTimes = Number(e.target.value) === 1 ? 1 : 2;
    radioSavePrefs();
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  });
  $('#radioEnPauseTimes').addEventListener('change', e => {
    const v = Number(e.target.value);
    R.enPauseTimes = ([1, 2, 3].indexOf(v) >= 0) ? v : 1;
    radioSavePrefs();
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  });
  $('#radioLoop').addEventListener('change', e => { R.loop = e.target.checked; radioSavePrefs(); });
}

/* ---------- 按钮按下反馈（iOS 需要 touchstart 才稳定触发 :active；同时加 .pressing 兜底） ---------- */
function bindPressFeedback() {
  document.addEventListener('touchstart', () => {}, { passive: true });
  const SEL = 'button, label.btn';
  document.addEventListener('pointerdown', e => {
    const b = e.target && e.target.closest && e.target.closest(SEL);
    if (b) b.classList.add('pressing');
  }, true);
  const clear = () => document.querySelectorAll('.pressing').forEach(b => b.classList.remove('pressing'));
  ['pointerup', 'pointercancel', 'pointerleave', 'touchend', 'touchcancel'].forEach(ev =>
    document.addEventListener(ev, clear, true));
  window.addEventListener('blur', clear);
}

/* ---------- 启动 ---------- */
async function boot() {
  try {
    const saved = localStorage.getItem('elp_pilot_accent');
    if (saved === 'us' || saved === 'gb') S.accent = saved;
  } catch (e) {}
  $('#accentBtn').textContent = S.accent === 'us' ? '美音' : '英音';

  bindPressFeedback();
  bindEvents();
  radioBind();
  try {
    const res = await fetch('data.json');
    S.items = await res.json();
  } catch (e) {
    document.body.innerHTML = '<p style="padding:24px">加载 data.json 失败：请通过本地服务器打开（http://127.0.0.1:8770/pilot/），不要直接双击 HTML。</p>';
    return;
  }
  S.idx = 0;
  renderItem();
  document.documentElement.dataset.ready = '1';
}
boot();
})();
