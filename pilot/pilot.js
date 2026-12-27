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
const R = {
  playing: false, idx: 0, mode: 'en_pause_en', pause: 0, rate: 1, enTimes: 2, enPauseTimes: 1,
  loop: true, unit: 'seq', groupRounds: 1, afterGroup: 'next', groupStart: 0, round: 1,
  sessionActive: false, token: 0, timer: null, resolveWait: null, resolvePlay: null, wake: null
};
const RADIO_PREFS_KEY = 'elp_pilot_radio';
const RADIO_STATE_KEY = 'elp_pilot_radio_state_v1';
const RADIO_MODE_NAMES = { pure_en: '纯英文', en_pause_en: '英停英', en_zh_en: '英中英', zh_pause_en: '中停英' };

function radioState() {
  return {
    unit: R.unit, idx: R.idx, round: R.round, groupStart: R.groupStart,
    groupRounds: R.groupRounds, afterGroup: R.afterGroup, loop: R.loop,
    sessionActive: R.sessionActive
  };
}
function radioGroupAt(i) {
  return RadioLogic.groupAt(S.items.length, R.unit, R.groupStart, i);
}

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
function radioSyncUI() {
  const set = (sel, val) => { const el = $(sel); if (el) el.value = val; };
  set('#radioPause', String(R.pause));
  set('#radioRate', String(R.rate));
  set('#radioEnTimes', String(R.enTimes));
  set('#radioEnPauseTimes', String(R.enPauseTimes));
  const lp = $('#radioLoop'); if (lp) lp.checked = R.loop;
  $$('#radioModes .state').forEach(b => b.classList.toggle('on', b.dataset.rm === R.mode));
  $$('#radioUnits .state').forEach(b => b.classList.toggle('on', b.dataset.unit === R.unit));
  const rv = R.groupRounds === Infinity ? 'inf' : String(R.groupRounds);
  $$('#radioRounds .state').forEach(b => b.classList.toggle('on', b.dataset.rounds === rv));
  $$('#radioAfter .state').forEach(b => b.classList.toggle('on', b.dataset.after === R.afterGroup));
  const grouped = R.unit !== 'seq';
  const inf = grouped && R.groupRounds === Infinity;
  const epw = $('#radioEnPauseWrap'); if (epw) epw.hidden = R.mode !== 'en_pause_en';
  const etw = $('#radioEnTimesWrap'); if (etw) etw.hidden = R.mode !== 'en_zh_en';
  const gopt = $('#radioGroupOpts'); if (gopt) gopt.hidden = !grouped;
  const arow = $('#radioAfter'); if (arow) arow.hidden = !grouped || inf;
  const lwrap = $('#radioLoopWrap'); if (lwrap) lwrap.hidden = inf || (grouped && R.afterGroup === 'stop');
  const gjump = $('#radioGroupJumpRow'); if (gjump) gjump.hidden = !grouped;
}
function radioRender() {
  const it = S.items[R.idx];
  if (!it) return;
  const modeLabel = R.mode === 'pure_en' ? '纯英文'
    : (R.mode === 'en_zh_en' ? `英中英(英${R.enTimes}遍)`
      : (R.mode === 'en_pause_en' ? `英停英(英${R.enPauseTimes}遍)` : (RADIO_MODE_NAMES[R.mode] || R.mode)));
  $('#radioIdx').textContent = `第 ${R.idx + 1} / ${S.items.length} 句 · ${modeLabel} · ${R.rate}x · ${S.accent === 'us' ? '美音' : '英音'}`;
  const meta = $('#radioMeta');
  if (meta) {
    if (R.unit === 'seq') {
      meta.textContent = `顺序播放 · ${R.loop ? '全部播完后从头循环' : '播完停止'}`;
    } else {
      const g = radioGroupAt(R.idx);
      const gName = R.unit === 'one' ? '单句一组' : `5句一组（第${g[0] + 1}–${g[1] + 1}句）`;
      const rounds = R.groupRounds === Infinity ? '无限' : R.groupRounds;
      const tail = R.groupRounds === Infinity ? '本组无限循环'
        : (R.afterGroup === 'stop' ? '本组后停止' : `自动下一组${R.loop ? ' · 全部播完从头循环' : ''}`);
      meta.textContent = `${gName} · 第 ${R.round} / ${rounds} 遍 · ${tail}`;
    }
  }
  $('#radioText').textContent = it.text;
  $('#radioZh').textContent = it.zh || '';
  radioSyncUI();
}
function finishRadio(status) {
  R.sessionActive = false;
  radioStop();
  radioSaveState(status);
  radioRender();
}
function radioAdvance() {
  const res = RadioLogic.advance(radioState(), S.items.length);
  R.idx = res.idx;
  R.round = res.round;
  if (res.done) { finishRadio(res.done); return false; }
  return true;
}
async function radioLoop() {
  const token = R.token;
  while (R.playing && token === R.token) {
    const it = S.items[R.idx];
    if (!it) break;
    radioRender();
    radioSaveState('playing');
    const en = `audio/${S.accent}/${it.id}.mp3`;
    const zh = `audio/zh/${it.id}.mp3`;
    const gap = R.pause === 0 ? 0 : 600;   // 句内切换间隔：0 秒时也不额外等待
    if (R.mode === 'pure_en') {
      await radioPlaySrc(en); if (token !== R.token) return;
      await radioWait(R.pause * 1000); if (token !== R.token) return;
    } else if (R.mode === 'en_pause_en') {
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
    if (!radioAdvance()) return;
  }
}
function radioStart() {
  if (R.playing) return;
  stopAudio();
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  // 全新开始（非暂停/非恢复）时：从当前句开始分组
  if (R.unit !== 'seq' && !R.sessionActive) {
    R.groupStart = R.idx;
    R.round = 1;
  }
  R.sessionActive = true;
  R.playing = true;
  R.token++;
  $('#radioToggle').textContent = '⏸ 暂停';
  if (navigator.wakeLock) {
    try { navigator.wakeLock.request('screen').then(w => { R.wake = w; }).catch(() => {}); } catch (e) {}
  }
  radioLoop();
}
function radioToggle() {
  if (R.playing) {
    radioStop();
    if (R.sessionActive) radioSaveState('paused');
  } else {
    radioStart();
  }
  radioRender();
}
function radioMoveSentence(d) {
  const n = S.items.length;
  if (!n) return;
  const res = RadioLogic.moveSentence(radioState(), n, d);
  R.idx = res.idx;
  R.round = res.round;
  if (res.groupStart !== undefined) R.groupStart = res.groupStart;
  if (R.playing) { radioStop(); radioStart(); }
  else { radioRender(); if (R.sessionActive) radioSaveState('paused'); }
}
function radioJumpGroup(d) {
  const n = S.items.length;
  if (!n || R.unit === 'seq') return;
  const res = RadioLogic.jumpGroup(radioState(), n, d);
  R.idx = res.idx;
  R.round = res.round;
  if (res.groupStart !== undefined) R.groupStart = res.groupStart;
  if (R.playing) { radioStop(); radioStart(); }
  else { radioRender(); if (R.sessionActive) radioSaveState('paused'); }
}
function radioSavePrefs() {
  try {
    localStorage.setItem(RADIO_PREFS_KEY, JSON.stringify({
      v: 2, mode: R.mode, unit: R.unit,
      groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds,
      afterGroup: R.afterGroup, loop: R.loop, pause: R.pause, rate: R.rate,
      enTimes: R.enTimes, enPauseTimes: R.enPauseTimes
    }));
  } catch (e) {}
}
function radioLoadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(RADIO_PREFS_KEY) || '{}');
    if ([0, 1, 2, 4].indexOf(Number(p.pause)) >= 0) R.pause = Number(p.pause);
    if ([0.8, 1, 1.2].indexOf(Number(p.rate)) >= 0) R.rate = Number(p.rate);
    if ([1, 2].indexOf(Number(p.enTimes)) >= 0) R.enTimes = Number(p.enTimes);
    if ([1, 2, 3].indexOf(Number(p.enPauseTimes)) >= 0) R.enPauseTimes = Number(p.enPauseTimes);
    if (typeof p.loop === 'boolean') R.loop = p.loop;
    if (RADIO_MODE_NAMES[p.mode]) R.mode = p.mode;
    if (['seq', 'one', 'five'].indexOf(p.unit) >= 0) R.unit = p.unit;
    if (p.groupRounds === 'inf') R.groupRounds = Infinity;
    else if ([1, 2, 3].indexOf(Number(p.groupRounds)) >= 0) R.groupRounds = Number(p.groupRounds);
    if (p.afterGroup === 'next' || p.afterGroup === 'stop') R.afterGroup = p.afterGroup;
  } catch (e) {}
}
function readRadioState() {
  try {
    const s = JSON.parse(localStorage.getItem(RADIO_STATE_KEY) || 'null');
    return (s && s.v === 1 && typeof s.idx === 'number') ? s : null;
  } catch (e) { return null; }
}
function radioSaveState(status) {
  const n = S.items.length;
  if (!n) return;
  const i = Math.max(0, Math.min(n - 1, R.idx));
  const it = S.items[i];
  if (!it) return;
  try {
    localStorage.setItem(RADIO_STATE_KEY, JSON.stringify({
      v: 1, status: status, idx: i, id: it.id,
      groupStart: R.groupStart, round: R.round, unit: R.unit,
      groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds,
      afterGroup: R.afterGroup, mode: R.mode, loop: R.loop, pause: R.pause, rate: R.rate,
      enTimes: R.enTimes, enPauseTimes: R.enPauseTimes, accent: S.accent,
      updatedAt: new Date().toISOString()
    }));
  } catch (e) {}
}
function radioApplyState(s, opts) {
  if (!s) return;
  if ([0, 1, 2, 4].indexOf(Number(s.pause)) >= 0) R.pause = Number(s.pause);
  if ([0.8, 1, 1.2].indexOf(Number(s.rate)) >= 0) R.rate = Number(s.rate);
  if ([1, 2].indexOf(Number(s.enTimes)) >= 0) R.enTimes = Number(s.enTimes);
  if ([1, 2, 3].indexOf(Number(s.enPauseTimes)) >= 0) R.enPauseTimes = Number(s.enPauseTimes);
  if (typeof s.loop === 'boolean') R.loop = s.loop;
  if (RADIO_MODE_NAMES[s.mode]) R.mode = s.mode;
  if (['seq', 'one', 'five'].indexOf(s.unit) >= 0) R.unit = s.unit;
  if (s.groupRounds === 'inf') R.groupRounds = Infinity;
  else if ([1, 2, 3].indexOf(Number(s.groupRounds)) >= 0) R.groupRounds = Number(s.groupRounds);
  if (s.afterGroup === 'next' || s.afterGroup === 'stop') R.afterGroup = s.afterGroup;
  if (s.accent === 'us' || s.accent === 'gb') S.accent = s.accent;
  const n = Math.max(1, S.items.length || 1);
  if (opts && opts.resetPosition) {
    R.idx = 0; R.groupStart = 0; R.round = 1;
  } else {
    R.idx = Math.max(0, Math.min(n - 1, Number(s.idx) || 0));
    R.groupStart = (R.unit === 'seq') ? 0 : Math.max(0, Math.min(n - 1, Number(s.groupStart) || 0));
    R.round = Math.max(1, Number(s.round) || 1);
  }
  const ab = $('#accentBtn'); if (ab) ab.textContent = S.accent === 'us' ? '美音' : '英音';
  try { localStorage.setItem('elp_pilot_accent', S.accent); } catch (e) {}
  prefetchAudio();
}
function radioShowResume() {
  const box = $('#resumeBox');
  if (!box) return;
  const s = readRadioState();
  if (!s || R.playing) { box.hidden = true; return; }
  const txt = $('#resumeText'), cont = $('#resumeBtn'), fresh = $('#resumeFreshBtn');
  const n = S.items.length || 1;
  const idx = Math.max(0, Math.min(n - 1, Number(s.idx) || 0));
  const modeName = RADIO_MODE_NAMES[s.mode] || s.mode;
  const roundInfo = s.unit === 'seq' ? '顺序播放'
    : `${s.unit === 'one' ? '单句一组' : '5句一组'} · 第 ${s.round}/${s.groupRounds === 'inf' ? '无限' : s.groupRounds} 遍`;
  const pos = `第 ${idx + 1} 句（${roundInfo}）`;
  if (s.status === 'group_done') {
    txt.textContent = `上次：本组已播放完成 · ${pos} · ${modeName}`;
    cont.hidden = false; cont.textContent = '↻ 重听本组';
  } else if (s.status === 'all_done') {
    txt.textContent = `上次：已全部播放完成 · ${pos} · ${modeName}`;
    cont.hidden = true;
  } else {
    txt.textContent = `上次：${pos} · ${modeName}`;
    cont.hidden = false; cont.textContent = '▶ 继续上次';
  }
  fresh.textContent = s.status === 'all_done' ? '▶ 从头开始' : '从头开始';
  box.hidden = false;
}
function radioBind() {
  radioLoadPrefs();
  radioSyncUI();
  $('#radioBtn').addEventListener('click', () => {
    $('#radioPanel').hidden = false;
    radioRender();
    radioShowResume();
  });
  $('#closeRadio').addEventListener('click', () => {
    radioStop();
    if (R.sessionActive) radioSaveState('paused');
    $('#radioPanel').hidden = true;
  });
  $('#radioToggle').addEventListener('click', radioToggle);
  $('#radioPrev').addEventListener('click', () => radioMoveSentence(-1));
  $('#radioNext').addEventListener('click', () => radioMoveSentence(1));
  $('#radioPrevGroup').addEventListener('click', () => radioJumpGroup(-1));
  $('#radioNextGroup').addEventListener('click', () => radioJumpGroup(1));
  $('#resumeBtn').addEventListener('click', () => {
    const s = readRadioState();
    if (!s) return;
    radioApplyState(s, { resetPosition: false });
    if (s.status === 'group_done') {
      if (R.unit !== 'seq') { R.idx = radioGroupAt(R.idx)[0]; R.round = 1; }
      R.sessionActive = true;
    } else {
      R.sessionActive = true;   // 恢复原分组边界与轮次
    }
    $('#resumeBox').hidden = true;
    radioSyncUI(); radioRender(); radioStart();
  });
  $('#resumeFreshBtn').addEventListener('click', () => {
    const s = readRadioState();
    if (s) radioApplyState(s, { resetPosition: true });
    else { R.idx = 0; R.groupStart = 0; R.round = 1; }
    R.sessionActive = false;
    $('#resumeBox').hidden = true;
    radioSyncUI(); radioRender(); radioStart();
  });
  $$('#radioModes .state').forEach(b => b.addEventListener('click', () => {
    const m = b.dataset.rm;
    if (!RADIO_MODE_NAMES[m] || R.mode === m) return;
    R.mode = m;
    radioSavePrefs();
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioUnits .state').forEach(b => b.addEventListener('click', () => {
    const u = b.dataset.unit;
    if (['seq', 'one', 'five'].indexOf(u) < 0 || R.unit === u) return;
    const wasPlaying = R.playing;
    if (wasPlaying) radioStop();
    R.unit = u;
    R.sessionActive = false;
    R.round = 1;
    if (u === 'seq') R.groupStart = 0; else R.groupStart = R.idx;
    radioSavePrefs();
    if (wasPlaying) radioStart(); else radioRender();
  }));
  $$('#radioRounds .state').forEach(b => b.addEventListener('click', () => {
    R.groupRounds = b.dataset.rounds === 'inf' ? Infinity : (Number(b.dataset.rounds) || 1);
    if (R.groupRounds !== Infinity && R.unit !== 'seq' && R.round > R.groupRounds) {
      R.round = 1; R.idx = radioGroupAt(R.idx)[0];
    }
    radioSavePrefs();
    if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioAfter .state').forEach(b => b.addEventListener('click', () => {
    R.afterGroup = b.dataset.after === 'stop' ? 'stop' : 'next';
    radioSavePrefs();
    radioRender();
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
  $('#radioLoop').addEventListener('change', e => {
    R.loop = e.target.checked;
    radioSavePrefs(); radioRender();
  });
}

/* ---------- 听写训练（只听不看）：横线内直接填写，打对/说对自动跳格 ---------- */
const dictAudio = new Audio();
const D = {
  open: false, idx: 0, session: null, rate: 1, plays: 0, done: false, playing: false, token: 0,
  sel: 0, partialText: '', lastInput: '', flashIdx: -1, flashTimer: null, wasFocused: false,
  recognizing: false, sr: null, lastFinalIndex: -1, speechAttempts: 0
};
const DICT_MSG_DEFAULT = '点横线直接打字，打对自动跳下一格；或点「🎤 说话」说整句，对的词自动上横线';

function dictItem() { return S.items[D.idx]; }
function dictInputEl() { return $('#dictInput'); }
function dictStopAudio() {
  D.token++;
  D.playing = false;
  try { dictAudio.pause(); dictAudio.onended = null; dictAudio.currentTime = 0; } catch (e) {}
  const b = $('#dictPlay');
  if (b) b.textContent = '🔊 播放原声';
}
function dictUpdateSpeakBtn() {
  const b = $('#dictSpeak');
  if (!b) return;
  b.textContent = D.recognizing ? '⏹ 停止' : '🎤 说话';
  b.classList.toggle('speaking', !!D.recognizing);
}
function dictStopSpeech() {
  const rec = D.sr;
  D.recognizing = false;
  D.sr = null;
  if (rec) {
    try { rec.onresult = null; rec.onerror = null; rec.onend = null; } catch (e) {}
    try { rec.stop(); } catch (e) {}
    try { rec.abort(); } catch (e) {}
  }
  dictUpdateSpeakBtn();
}
function dictStartSpeech() {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const msg = $('#dictMsg');
  if (!Ctor) {
    msg.textContent = '这个浏览器不支持网页语音识别，请用键盘打字';
    msg.className = 'note warn';
    return;
  }
  if (D.done || !D.session) return;
  dictStopSpeech();
  dictBlur();
  try {
    const rec = new Ctor();
    D.sr = rec;
    D.recognizing = true;
    D.lastFinalIndex = -1;
    const rawEl = $('#dictRaw'); if (rawEl) { rawEl.hidden = true; rawEl.textContent = ''; }
    const ua = navigator.userAgent || '';
    const isAppleTouch = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    rec.lang = S.accent === 'gb' ? 'en-GB' : 'en-US';
    // iOS/iPadOS 上连续识别(continuous=true)常被服务拒绝，改用单次识别 + onend 自动续听
    rec.continuous = !isAppleTouch;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    {
      const m0 = $('#dictMsg');
      m0.textContent = '正在启动语音识别…';
      m0.className = 'note';
    }
    rec.onstart = () => {
      const m = $('#dictMsg');
      m.textContent = '🎤 正在听你说英语…说完继续听；点「⏹ 停止」结束';
      m.className = 'note';
      dictUpdateSpeakBtn();
    };
    rec.onresult = e => {
      if (D.sr !== rec) return;
      let finals = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        if (i <= D.lastFinalIndex) continue;
        const r = e.results[i];
        if (r.isFinal) { finals += ' ' + r[0].transcript; D.lastFinalIndex = i; }
        else interim += ' ' + r[0].transcript;
      }
      const rawEl = $('#dictRaw');
      if (rawEl && (finals.trim() || interim.trim())) {
        rawEl.hidden = false;
        rawEl.textContent = '🎤 识别原文：' + (finals.trim() || interim.trim());
      }
      if (finals.trim()) {
        const before = D.session ? DictationLogic.stats(D.session).self : 0;
        D.speechAttempts++;
        const r = dictProcessBulk(finals.trim(), { speech: true }) || { ok: 0, bad: [] };
        const after = D.session ? DictationLogic.stats(D.session).self : 0;
        const total = D.session ? D.session.words.length : 0;
        if (!D.done) {
          const m = $('#dictMsg');
          if (r.ok) { m.textContent = `✓ 本次新增 ${after - before} 词，累计 ${after}/${total}`; m.className = 'note ok'; }
          else if (r.already && !r.bad.length) { m.textContent = `这些词已填过（本次新增 0），继续说`; m.className = 'note'; }
          else if (r.bad.length) { m.textContent = `未匹配：${r.bad.join(' ')}，请再说一次`; m.className = 'note warn'; }
          dictRenderHeader();
          dictUpdateTools();
        }
      } else if (interim.trim()) {
        const m = $('#dictMsg');
        m.textContent = `🎤 听到：${interim.trim()}`;
        m.className = 'note';
      }
    };
    rec.onerror = e => {
      if (D.sr !== rec) return;
      const code = e && e.error;
      const m = $('#dictMsg');
      if (code === 'no-speech') return; // 由 onend 自动继续
      if (code === 'aborted') return;
      D.recognizing = false;
      let tip = '语音识别出错（' + (code || '未知') + '）';
      if (code === 'not-allowed') tip = '语音识别被拒绝（not-allowed）：请确认已允许麦克风，并检查系统「听写」是否开启';
      else if (code === 'service-not-allowed') tip = '语音识别服务不可用（service-not-allowed）：请检查系统「听写」/Siri 是否开启，或用 Safari 重试';
      else if (code === 'audio-capture') tip = '没有可用的麦克风（audio-capture）';
      else if (code === 'network') tip = '语音识别需要网络，请检查网络（network）';
      else if (code === 'language-not-supported') tip = '当前设备不支持该英语识别语言（language-not-supported）';
      m.textContent = tip;
      m.className = 'note bad';
      dictUpdateSpeakBtn();
    };
    rec.onend = () => {
      if (D.sr !== rec) return;
      if (D.recognizing && D.open && !D.done) {
        try { rec.start(); return; } catch (e) {}
      }
      D.recognizing = false;
      dictUpdateSpeakBtn();
    };
    rec.start();
    dictUpdateSpeakBtn();
  } catch (e) {
    D.recognizing = false;
    msg.textContent = '无法启动语音识别：' + (e && e.message ? e.message : e);
    msg.className = 'note bad';
    dictUpdateSpeakBtn();
  }
}
function dictToggleSpeech() {
  if (D.recognizing) {
    dictStopSpeech();
    const m = $('#dictMsg');
    m.textContent = '已停止说话';
    m.className = 'note';
    return;
  }
  dictStartSpeech();
}
function dictFirstUnfilledFrom(from) {
  const s = D.session;
  if (!s) return -1;
  const n = s.filled.length;
  if (!n) return -1;
  const start = (typeof from === 'number' && from >= 0) ? from : -1;
  for (let k = 1; k <= n; k++) {
    const i = (start + k + n) % n;
    if (!s.filled[i]) return i;
  }
  return -1;
}
function dictFindTarget(word) {
  const s = D.session;
  if (!s) return -1;
  const key = DictationLogic.typingForm(word);
  if (!key) return -1;
  if (D.sel >= 0 && D.sel < s.filled.length && !s.filled[D.sel] && s.keys[D.sel] === key) return D.sel;
  for (let i = 0; i < s.keys.length; i++) {
    if (!s.filled[i] && s.keys[i] === key) return i;
  }
  return -1;
}
function dictRenderHeader() {
  const it = dictItem();
  if (!it || !D.session) return;
  const st = DictationLogic.stats(D.session);
  $('#dictIdx').textContent = `第 ${D.idx + 1} / ${S.items.length} 句 · 已填 ${st.filled} / ${st.total} 词`;
  $('#dictPlays').textContent = `已听 ${D.plays} 遍`;
  $('#dictPrev').disabled = D.idx === 0;
  $('#dictNext').disabled = D.idx === S.items.length - 1;
  $('#dictDoneNext').disabled = D.idx === S.items.length - 1;
  $$('#dictRateRow .state').forEach(b => b.classList.toggle('on', Number(b.dataset.dr) === D.rate));
  if (D.done) {
    $('#dictDoneStats').innerHTML = `独立听出：<b>${st.self}</b> / ${st.total} 词<br>提示获得：${st.hint} 词　显示答案：${st.answer} 词<br>原声播放：${D.plays} 遍　口语识别：${D.speechAttempts} 段`;
  }
}
function dictRenderLines() {
  const wrap = $('#dictLines');
  if (!wrap) return;
  wrap.innerHTML = '';
  const s = D.session;
  if (!s) return;
  s.lines.forEach(range => {
    const line = document.createElement('div');
    line.className = 'dict-line';
    for (let i = range[0]; i < range[1]; i++) {
      const sp = document.createElement('span');
      const f = s.filled[i];
      if (f) {
        sp.className = 'dict-word w-' + f.source;
        sp.textContent = s.words[i];
      } else if (i === D.sel) {
        sp.className = 'dict-word sel' + (D.partialText ? ' typing' : '');
        sp.textContent = D.partialText || '';
        const caret = document.createElement('span');
        caret.className = 'dict-caret';
        sp.appendChild(caret);
      } else {
        sp.className = 'dict-word blank';
        sp.textContent = '';
      }
      if (D.flashIdx === i) sp.classList.add('flash-bad');
      sp.dataset.i = String(i);
      line.appendChild(sp);
    }
    wrap.appendChild(line);
  });
  if (D.sel >= 0) {
    const selEl = wrap.querySelector('.dict-word.sel');
    if (selEl && selEl.scrollIntoView) {
      try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
  }
}
function dictUpdateTools() {
  const s = D.session;
  if (!s) return;
  const st = DictationLogic.stats(s);
  $('#dictToolsRow').hidden = D.done;
  $('#dictMsg').hidden = D.done;
  $('#dictHint').disabled = D.done || st.unfilled === 0;
  $('#dictReveal').disabled = D.done || st.unfilled === 0;
  $('#dictKeyBtn').disabled = D.done;
  $('#dictSpeak').disabled = D.done;
}
function dictBlur() {
  const el = dictInputEl();
  if (el) { try { el.blur(); } catch (e) {} }
  D.lastInput = '';
  setTimeout(dictFitKeyboard, 100);
}
function dictShowDone(kind) {
  if (D.done) return;
  D.done = true;
  dictStopSpeech();
  const it = dictItem();
  const st = DictationLogic.stats(D.session);
  $('#dictDoneTitle').textContent = kind === 'reveal' ? '答案已显示' : '🎉 听写完成';
  $('#dictDoneEn').textContent = it.text;
  $('#dictDoneZh').textContent = it.zh || '';
  $('#dictDoneStats').innerHTML = `独立听出：<b>${st.self}</b> / ${st.total} 词<br>提示获得：${st.hint} 词　显示答案：${st.answer} 词<br>原声播放：${D.plays} 遍　口语识别：${D.speechAttempts} 段`;
  $('#dictDone').hidden = false;
  D.wasFocused = false;
  dictBlur();
  dictUpdateTools();
  dictRenderHeader();
  const body = $('#dictBody'); if (body) body.scrollTop = 0;
}
function dictFlashCell(i) {
  D.flashIdx = i;
  if (D.flashTimer) clearTimeout(D.flashTimer);
  D.flashTimer = setTimeout(() => { D.flashIdx = -1; D.flashTimer = null; dictRenderLines(); }, 380);
}
function dictClearInput() {
  D.partialText = '';
  D.lastInput = '';
  const el = dictInputEl();
  if (el) el.value = '';
}
function dictStartSentence(i) {
  const n = S.items.length;
  if (!n) return;
  dictStopSpeech();
  D.idx = Math.max(0, Math.min(n - 1, i));
  const it = dictItem();
  D.session = DictationLogic.createSession(it.text, it.chunks);
  D.plays = 0;
  D.done = false;
  D.playing = false;
  D.sel = 0;
  D.partialText = '';
  D.lastInput = '';
  D.flashIdx = -1;
  D.speechAttempts = 0;
  const rawEl0 = $('#dictRaw'); if (rawEl0) { rawEl0.hidden = true; rawEl0.textContent = ''; }
  if (D.flashTimer) { clearTimeout(D.flashTimer); D.flashTimer = null; }
  dictStopAudio();
  dictBlur();
  $('#dictDone').hidden = true;
  const msg = $('#dictMsg');
  if (msg) { msg.textContent = DICT_MSG_DEFAULT; msg.className = 'note'; }
  const body = $('#dictBody'); if (body) body.scrollTop = 0;
  enqueueBlob(`audio/${S.accent}/${it.id}.mp3`);
  dictRenderLines();
  dictUpdateTools();
  dictRenderHeader();
  const pb = $('#dictPlay'); if (pb) pb.textContent = '🔊 播放原声';
}
function dictPlay() {
  const it = dictItem();
  if (!it || !D.open) return;
  if (D.recognizing) dictStopSpeech();   // 避免把原声识别成答案
  dictStopAudio();
  const token = ++D.token;
  const path = `audio/${S.accent}/${it.id}.mp3`;
  const real = audioSrcFor(path);
  if (dictAudio.dataset.src === real) {
    try { dictAudio.currentTime = 0; } catch (e) {}
    try { dictAudio.load(); } catch (e) {}
  } else {
    dictAudio.dataset.src = real;
    dictAudio.src = real;
  }
  dictAudio.playbackRate = D.rate;
  D.plays++;
  D.playing = true;
  $('#dictPlay').textContent = '🔊 播放中…';
  dictRenderHeader();
  dictAudio.onended = () => {
    if (token !== D.token) return;
    D.playing = false;
    $('#dictPlay').textContent = '🔊 再听一遍';
  };
  dictAudio.onerror = () => {
    if (token !== D.token) return;
    D.playing = false;
    $('#dictPlay').textContent = '🔊 播放原声';
  };
  const p = dictAudio.play();
  if (p && p.catch) p.catch(() => {
    if (token !== D.token) return;
    D.playing = false;
    $('#dictPlay').textContent = '🔊 播放原声';
  });
}
function dictProcessBulk(text, opts) {
  const s = D.session;
  if (!s || D.done) return { ok: 0, bad: [], already: 0 };
  const speech = !!(opts && opts.speech);
  if (speech) {
    const prevSel = D.sel;
    const r = DictationLogic.processSpeech(s, text, D.sel);
    if (D.sel < 0 || (D.sel >= 0 && s.filled[D.sel])) D.sel = dictFirstUnfilledFrom(prevSel >= 0 ? prevSel : -1);
    const ok = r.newFilled.length, bad = r.unmatched, already = r.already;
    const msg = $('#dictMsg');
    if (ok && bad.length) { msg.textContent = `✓ 本次新增 ${ok} 词；未匹配：${bad.join(' ')}，继续说`; msg.className = 'note warn'; }
    else if (ok) { msg.textContent = `✓ 本次新增 ${ok} 词`; msg.className = 'note ok'; }
    else if (already) { msg.textContent = `这些词已填过（新增 0），继续说`; msg.className = 'note'; }
    else if (bad.length) { msg.textContent = `未匹配：${bad.join(' ')}，请再说一次`; msg.className = 'note warn'; }
    dictClearInput();
    dictRenderLines();
    dictRenderHeader();
    dictUpdateTools();
    if (DictationLogic.isComplete(s)) dictShowDone('done');
    return { ok: ok, bad: bad, already: already };
  }
  const tokens = DictationLogic.splitInput(text);
  let ok = 0;
  const bad = [];
  for (let k = 0; k < tokens.length; k++) {
    const norm = DictationLogic.normalizeWord(tokens[k]);
    if (!norm) continue;
    const prevSel = D.sel;
    const hit = dictFindTarget(norm);
    if (hit >= 0) {
      s.filled[hit] = { source: 'self' };
      ok++;
      if (hit === prevSel || (prevSel >= 0 && s.filled[prevSel]) || prevSel < 0) {
        D.sel = dictFirstUnfilledFrom(hit);
      }
    } else {
      bad.push(tokens[k]);
    }
  }
  const msg = $('#dictMsg');
  if (ok && bad.length) {
    msg.textContent = speech ? `✓ 听到 ${ok} 个；未匹配：${bad.join(' ')}，继续说` : `✓ 填对 ${ok} 个；未匹配：${bad.join(' ')}`;
    msg.className = 'note warn';
  } else if (ok) {
    msg.textContent = `✓ 填对 ${ok} 个词`;
    msg.className = 'note ok';
  } else if (bad.length) {
    msg.textContent = speech ? `未匹配：${bad.join(' ')}，请再说一次` : `未匹配：${bad.join(' ')}`;
    msg.className = 'note warn';
    if (!speech && D.sel >= 0) dictFlashCell(D.sel);
  }
  dictClearInput();
  dictRenderLines();
  dictRenderHeader();
  dictUpdateTools();
  if (DictationLogic.isComplete(s)) dictShowDone('done');
  return { ok: ok, bad: bad };
}
// 逐字母输入：只保留能成为某个未填单词前缀的字母；凑成完整正确单词自动填上并跳到下一格
function dictTypeLetter(rawCh) {
  const s = D.session;
  if (!s || D.done) return;
  const c = String(rawCh || '').toLowerCase();
  const el = dictInputEl();
  if (!/^[a-z0-9]$/.test(c)) {
    if (el) el.value = D.partialText;
    return;
  }
  if (D.sel < 0 || D.sel >= s.filled.length || s.filled[D.sel]) {
    D.sel = dictFirstUnfilledFrom(D.sel >= 0 ? D.sel : -1);
    D.partialText = '';
  }
  if (D.sel < 0) return;
  const nextBuf = D.partialText + c;
  const selUnfilled = D.sel >= 0 && !s.filled[D.sel];
  const selIsPrefix = selUnfilled && s.keys[D.sel].indexOf(nextBuf) === 0;
  let anyPrefix = false;
  for (let i = 0; i < s.keys.length; i++) {
    if (!s.filled[i] && s.keys[i].indexOf(nextBuf) === 0) { anyPrefix = true; break; }
  }
  const msg = $('#dictMsg');
  if (!anyPrefix) {
    const prevSel = D.sel;
    D.partialText = '';
    D.lastInput = '';
    if (el) el.value = '';
    msg.textContent = '这个字母不对，这一格已清零，请再听一次';
    msg.className = 'note warn';
    if (prevSel >= 0) dictFlashCell(prevSel);
    dictRenderLines();
    dictRenderHeader();
    return;
  }
  let completeIdx = -1;
  if (selIsPrefix) {
    if (s.keys[D.sel] === nextBuf) completeIdx = D.sel;
    // 选中的格还是更长单词的前缀时，不提前填到别的短词上
  } else {
    for (let i = 0; i < s.keys.length; i++) {
      if (!s.filled[i] && s.keys[i] === nextBuf) { completeIdx = i; break; }
    }
  }
  if (completeIdx >= 0) {
    const s2 = D.session;
    const prevSel = D.sel;
    s2.filled[completeIdx] = { source: 'self' };
    const word = s2.words[completeIdx];
    if (completeIdx === prevSel || (prevSel >= 0 && s2.filled[prevSel]) || prevSel < 0) {
      D.sel = dictFirstUnfilledFrom(completeIdx);
    }
    D.partialText = '';
    D.lastInput = '';
    if (el) el.value = '';
    msg.textContent = `✓ 填对：${word}`;
    msg.className = 'note ok';
    dictRenderLines();
    dictRenderHeader();
    dictUpdateTools();
    if (DictationLogic.isComplete(s2)) dictShowDone('done');
    return;
  }
  D.partialText = nextBuf;
  D.lastInput = nextBuf;
  if (el) el.value = nextBuf;
  msg.textContent = '';
  msg.className = 'note';
  dictRenderLines();
  dictRenderHeader();
}
function dictHandleInput(e) {
  const el = e.target;
  if (!D.open || D.done || !D.session) { el.value = ''; return; }
  const cur = el.value || '';
  const prev = D.lastInput || '';
  const appended = cur.indexOf(prev) === 0 ? cur.slice(prev.length) : cur;
  if (/\s/.test(appended) || appended.length > 1) {
    // 语音听写/联想/粘贴一次插入整词或词组：按整词自动匹配
    if (!cur.trim()) {
      dictClearInput();
      dictRenderLines();
      return;
    }
    dictProcessBulk(cur, null);
    return;
  }
  if (cur.length < prev.length) {
    // 退格
    D.lastInput = cur;
    D.partialText = cur;
    dictRenderLines();
    dictRenderHeader();
    return;
  }
  if (appended.length === 1) {
    D.lastInput = cur;
    dictTypeLetter(appended);
  }
}
function dictFitKeyboard() {
  const panel = $('#dictPanel');
  if (!panel || panel.hidden) return;
  const pin = panel.querySelector('.dict-in');
  const vv = window.visualViewport;
  if (vv && vv.height && vv.height < window.innerHeight - 80) {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    panel.style.paddingBottom = kb + 'px';
    pin.style.height = Math.max(260, vv.height - 12) + 'px';
  } else {
    panel.style.paddingBottom = '';
    pin.style.height = '';
  }
}
function dictFocusInput() {
  const s = D.session;
  if (!s || D.done) return;
  dictStopSpeech();
  if (D.sel < 0 || s.filled[D.sel]) {
    D.sel = dictFirstUnfilledFrom(D.sel >= 0 ? D.sel : -1);
    D.partialText = '';
    D.lastInput = '';
    const el0 = dictInputEl(); if (el0) el0.value = '';
    dictRenderLines();
    dictRenderHeader();
  }
  const el = dictInputEl();
  if (!el) return;
  D.lastInput = el.value || '';
  try { el.focus(); } catch (e) {}
  setTimeout(dictFitKeyboard, 250);
  setTimeout(() => {
    const selEl = document.querySelector('#dictLines .dict-word.sel');
    if (selEl && selEl.scrollIntoView) { try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }, 260);
}
function dictKeepFocus() {
  if (!(D.wasFocused && D.open && !D.done)) return;
  const el = dictInputEl();
  if (el) { try { el.focus(); } catch (e) {} }
}
function dictSelectCell(i) {
  const s = D.session;
  if (!s || D.done) return;
  if (i < 0 || i >= s.filled.length || s.filled[i]) return;
  dictStopSpeech();
  if (D.sel !== i) {
    D.sel = i;
    const el = dictInputEl();
    if (el) el.value = '';
    D.partialText = '';
    D.lastInput = '';
  }
  dictRenderLines();
  dictRenderHeader();
  dictFocusInput();
}
function dictOpen() {
  if (R.playing) { radioStop(); if (R.sessionActive) radioSaveState('paused'); radioRender(); }
  stopAudio();
  try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  D.open = true;
  $('#dictPanel').hidden = false;
  dictStartSentence(S.idx);
  dictFitKeyboard();
}
function dictClose() {
  dictStopSpeech();
  dictStopAudio();
  D.open = false;
  dictBlur();
  $('#dictPanel').hidden = true;
  $('#dictPanel').style.paddingBottom = '';
  const pin = $('#dictPanel').querySelector('.dict-in');
  if (pin) pin.style.height = '';
  if (S.idx !== D.idx) { S.idx = D.idx; renderItem(); }
}
function dictBind() {
  $('#dictBtn').addEventListener('click', dictOpen);
  $('#closeDict').addEventListener('click', dictClose);
  $('#dictPlay').addEventListener('click', () => { dictPlay(); dictKeepFocus(); });
  $('#dictReplay').addEventListener('click', () => { dictPlay(); dictKeepFocus(); });
  $('#dictKeyBtn').addEventListener('click', () => { dictFocusInput(); });
  $('#dictSpeak').addEventListener('click', () => { dictToggleSpeech(); });
  document.addEventListener('pointerdown', e => {
    if (D.open) D.wasFocused = (document.activeElement === dictInputEl());
  }, true);
  ['#dictPlay', '#dictReplay', '#dictHint', '#dictReveal'].forEach(sel => {
    const b = $(sel);
    if (b) b.addEventListener('mousedown', e => { if (D.open && document.activeElement === dictInputEl()) e.preventDefault(); });
  });
  $$('#dictRateRow .state').forEach(b => b.addEventListener('mousedown', e => {
    if (D.open && document.activeElement === dictInputEl()) e.preventDefault();
  }));
  $('#dictLines').addEventListener('click', e => {
    const el = e.target && e.target.closest ? e.target.closest('.dict-word') : null;
    if (!el) return;
    const idx = Number(el.dataset.i);
    if (!isNaN(idx)) dictSelectCell(idx);
  });
  $('#dictInput').addEventListener('input', dictHandleInput);
  $('#dictInput').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') { e.preventDefault(); }
  });
  $('#dictInput').addEventListener('focus', () => {
    setTimeout(dictFitKeyboard, 280);
    setTimeout(() => {
      const selEl = document.querySelector('#dictLines .dict-word.sel');
      if (selEl && selEl.scrollIntoView) { try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    }, 300);
  });
  $('#dictInput').addEventListener('blur', () => { setTimeout(dictFitKeyboard, 150); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', dictFitKeyboard);
    window.visualViewport.addEventListener('scroll', dictFitKeyboard);
  }
  $('#dictHint').addEventListener('click', () => {
    if (!D.session || D.done) return;
    const i = DictationLogic.hintOne(D.session);
    if (i < 0) return;
    if (D.sel === i || (D.sel >= 0 && D.session.filled[D.sel])) {
      D.sel = dictFirstUnfilledFrom(i);
      dictClearInput();
    }
    $('#dictMsg').textContent = `已提示第 ${i + 1} 个词（橙色）`;
    $('#dictMsg').className = 'note warn';
    dictRenderLines();
    dictRenderHeader();
    dictUpdateTools();
    if (DictationLogic.isComplete(D.session)) dictShowDone('done');
    dictKeepFocus();
  });
  $('#dictReveal').addEventListener('click', () => {
    if (!D.session || D.done) return;
    dictStopSpeech();
    DictationLogic.revealAll(D.session);
    dictClearInput();
    dictRenderLines();
    dictRenderHeader();
    dictUpdateTools();
    dictShowDone('reveal');
  });
  $('#dictPrev').addEventListener('click', () => { if (D.idx > 0) dictStartSentence(D.idx - 1); });
  $('#dictNext').addEventListener('click', () => { if (D.idx < S.items.length - 1) dictStartSentence(D.idx + 1); });
  $('#dictDoneNext').addEventListener('click', () => { if (D.idx < S.items.length - 1) dictStartSentence(D.idx + 1); });
  $('#dictRedo').addEventListener('click', () => dictStartSentence(D.idx));
  $$('#dictRateRow .state').forEach(b => b.addEventListener('click', () => {
    D.rate = Number(b.dataset.dr) || 1;
    try { dictAudio.playbackRate = D.rate; } catch (e) {}
    dictRenderHeader();
    dictKeepFocus();
  }));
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
  dictBind();
  try {
    const res = await fetch('data.json');
    S.items = await res.json();
  } catch (e) {
    document.body.innerHTML = '<p style="padding:24px">加载 data.json 失败：请通过本地服务器打开（http://127.0.0.1:8770/pilot/），不要直接双击 HTML。</p>';
    return;
  }
  S.idx = 0;
  renderItem();
  radioRender();
  document.documentElement.dataset.ready = '1';
}
boot();
})();
