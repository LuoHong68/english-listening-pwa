(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const APP_VERSION = 'm1-1.0';
const AUDIO_CACHE = 'm1-unified-audio-v1';

/* ---------- 持久化：IndexedDB（独立于旧应用），失败退回 localStorage ---------- */
const DB_NAME = 'm1_unified_v1', STORE = 'records', LS_KEY = 'm1_records_v1';
const LS_POS = 'm1_practice_pos_v1', LS_RADIO_STATES = 'm1_radio_states_v1', LS_RADIO_PREFS = 'm1_radio_prefs_v1', LS_RATE = 'm1_practice_rate_v1';
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((res, rej) => {
    if (!('indexedDB' in window)) return rej(new Error('no indexedDB'));
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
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
function readJsonLS(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; } }
function writeJsonLS(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }

/* ---------- 全局状态 ---------- */
const S = {
  stage: null, resources: null, samples: null, scopes: {}, legacyMap: {},
  view: 'home', backTarget: null, catalogPart: null, catalogFilter: 'all', catalogQuery: '',
  practice: { scopeId: null, items: [], idx: 0 },
};
let cur = null;
const MEM = {};
const audio = new Audio();
const recAudio = new Audio();
const previewAudio = new Audio();
let playToken = 0;
let recorder = null, recStream = null, recChunks = [], recStart = 0;
function preservePitch(a) {
  try { a.preservesPitch = true; a.webkitPreservesPitch = true; a.mozPreservesPitch = true; } catch (e) {}
}
[audio, recAudio, previewAudio].forEach(preservePitch);

function freshState() {
  return { listen: null, listenIndependent: null, hints: [], visibleHints: [], retest: null, speak: null, plays: 0, recUrl: null };
}
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(t._tm);
  t._tm = setTimeout(() => { t.hidden = true; }, 2200);
}
const RAW_TYPE = { word: '单词', phrase: '短语', sentence: '句子' };
function moduleLabel(it) {
  if (!it) return '';
  if (it.module === 'A') return '速练 A';
  if (it.module === 'B') return '精练 B';
  if (it.module === 'AB') return 'A+B';
  return it.stageName || '样本';
}
function moduleShort(it) {
  if (it.module === 'A') return 'A';
  if (it.module === 'B') return 'B';
  if (it.module === 'AB') return 'AB';
  return 'S';
}
function resourceFor(resId) { return (S.resources && S.resources.resources && S.resources.resources[resId]) || null; }
function resFile(resId) { const r = resourceFor(resId); return r ? r.file : ''; }
function itemAudioFile(it, lang) { return resFile(lang === 'zh' ? it.zhResId : it.audioResId); }
function itemDuration(it) { const r = resourceFor(it.audioResId); return r ? r.duration : 0; }

/* ---------- 音频 Blob 预热（只预热当前与相邻句，避免一次拉取 1,150 条） ---------- */
const BLOBS = {}, BLOB_LOADING = {};
let blobQueue = [], blobBusy = 0;
const BLOB_CONCURRENCY = 4;
function loadBlob(path) {
  if (!path) return Promise.resolve(null);
  if (BLOBS[path]) return Promise.resolve(BLOBS[path]);
  if (BLOB_LOADING[path]) return BLOB_LOADING[path];
  BLOB_LOADING[path] = fetch(path).then(r => {
    if (!r.ok) throw new Error('http ' + r.status);
    return r.blob();
  }).then(b => {
    const u = URL.createObjectURL(b);
    BLOBS[path] = u; delete BLOB_LOADING[path]; return u;
  }).catch(() => { delete BLOB_LOADING[path]; return null; });
  return BLOB_LOADING[path];
}
function pumpBlobs() {
  while (blobBusy < BLOB_CONCURRENCY && blobQueue.length) {
    const path = blobQueue.shift();
    blobBusy++;
    loadBlob(path).finally(() => { blobBusy--; pumpBlobs(); });
  }
}
function enqueueBlob(path) {
  if (!path || BLOBS[path] || BLOB_LOADING[path] || blobQueue.indexOf(path) >= 0) return;
  blobQueue.push(path); pumpBlobs();
}
function audioSrcFor(path) { if (BLOBS[path]) return BLOBS[path]; enqueueBlob(path); return path; }
function warmItem(it) { if (!it) return; enqueueBlob(itemAudioFile(it, 'en')); enqueueBlob(itemAudioFile(it, 'zh')); }
function warmAround(items, idx) {
  [idx - 1, idx, idx + 1, idx + 2].forEach(k => { if (k >= 0 && k < items.length) warmItem(items[k]); });
}
function stopAudio() {
  playToken++;
  audio.onended = null;
  try { audio.pause(); audio.currentTime = 0; } catch (e) {}
}
function playNormal(rate) {
  if (!cur || !S.practice.items.length) return;
  stopAudio();
  const token = ++playToken;
  const item = S.practice.items[S.practice.idx];
  const path = itemAudioFile(item, 'en');
  audio.src = audioSrcFor(path);
  audio.playbackRate = rate || 1;
  cur.plays = (cur.plays || 0) + 1;
  audio.play().catch(() => {});
  return token;
}
function playChunks() {
  // 当前第一阶段数据暂无分段音频，回退整句；后续数据补齐 chunks 资源后可扩展分段播放
  playNormal(currentPracticeRate());
}
function applyPitch(a) { preservePitch(a); }
function playOriginalThenMine() {
  if (!cur || !cur.recUrl) return;
  stopAudio();
  const token = ++playToken;
  const item = S.practice.items[S.practice.idx];
  audio.src = audioSrcFor(itemAudioFile(item, 'en'));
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

/* ---------- 练习范围 / 位置 ---------- */
function readPracticePos() { const v = readJsonLS(LS_POS, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function savePracticePos(scopeId, id) {
  const p = readPracticePos(); p[scopeId] = id; writeJsonLS(LS_POS, p);
}
function resumeTextFor(scopeId) {
  const items = S.scopes[scopeId] || [];
  const p = readPracticePos();
  const idx = items.findIndex(x => x.id === p[scopeId]);
  return idx >= 0 ? `上次：第 ${idx + 1} / ${items.length} 句` : '尚未开始';
}
function getPracticeRate() {
  const el = $('#practiceRate');
  const v = el ? Number(el.value) : 1;
  return ([0.7, 0.8, 0.9, 1, 1.1, 1.2].indexOf(v) >= 0) ? v : 1;
}
function currentPracticeRate() { return getPracticeRate(); }
function setPracticeRateUI(v) {
  // 练习语速不跨会话保存：每次打开应用默认 1.00× 正常语速盲听；慢速只作当前辅助
  const el = $('#practiceRate');
  if (el) el.value = String(v);
}
function loadPracticeRate() {
  setPracticeRateUI(1);
}

/* ---------- 视图切换 ---------- */
function setView(view) {
  S.view = view;
  $('#viewHome').hidden = view !== 'home';
  $('#viewCatalog').hidden = view !== 'catalog';
  $('#viewPractice').hidden = view !== 'practice';
  $('#backBtn').hidden = view === 'home';
  $('#practiceFooter').hidden = view !== 'practice';
  if (view === 'home') {
    $('#appTitle').textContent = '英语听说 · M1 本地样板';
    $('#appSub').textContent = '第一阶段 · 仅美音 Emma · 本地构建';
    S.backTarget = null;
    renderHome();
  } else if (view === 'catalog') {
    $('#appTitle').textContent = '课程目录';
    $('#appSub').textContent = S.catalogPart ? `第一阶段 · 第${S.catalogPart}部分` : '第一阶段';
  } else if (view === 'practice') {
    $('#appTitle').textContent = CoreLogic.scopeLabel(S.practice.scopeId, S.stage ? S.stage.parts : []);
    $('#appSub').textContent = `第 ${S.practice.idx + 1} / ${S.practice.items.length} 句 · 仅美音`;
  }
}
function goBack() {
  stopAudio();
  try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  if (S.backTarget && S.backTarget.view === 'catalog' && S.backTarget.part) {
    const part = S.backTarget.part; S.backTarget = null; openCatalog(part); return;
  }
  S.backTarget = null;
  setView('home');
}
function openPractice(scopeId, startId) {
  if (recorder && recorder.state === 'recording') stopRec();
  stopPreview();
  stopAudio();
  const items = S.scopes[scopeId] || [];
  if (!items.length) { toast('这个范围暂无课程'); return; }
  S.practice.scopeId = scopeId;
  S.practice.items = items;
  const pos = readPracticePos();
  let idx = startId ? items.findIndex(x => x.id === startId) : -1;
  if (idx < 0) idx = items.findIndex(x => x.id === pos[scopeId]);
  if (idx < 0) idx = 0;
  S.practice.idx = idx;
  setView('practice');
  $('#appTitle').textContent = CoreLogic.scopeLabel(scopeId, S.stage.parts);
  $('#appSub').textContent = `第 ${idx + 1} / ${items.length} 句 · 仅美音`;
  renderItem();
}

/* ---------- 首页 ---------- */
function renderHome() {
  if (!S.stage) return;
  const st = S.stage.stats;
  $('#homeStats').textContent = `${st.total.toLocaleString()} 条 · 速练 A ${st.aEntries} · 精练 B ${st.bEntries} · 单词 ${st.word} / 短语 ${st.phrase} / 句子 ${st.sentence}`;
  $('#countA').textContent = st.aEntries;
  $('#countB').textContent = st.bEntries;
  $('#resumeA').textContent = resumeTextFor('moduleA');
  $('#resumeB').textContent = resumeTextFor('moduleB');
  $('#courseVersion').textContent = S.stage.courseVersion + '（索引 v' + S.stage.indexVersion + '）';
  const meta = `课程 ${st.total} 条；速练 ${st.aEntries} 条 = 仅A ${st.aOnly} + A+B ${st.ab}；精练 ${st.bEntries} 条 = 仅B ${st.bOnly} + A+B ${st.ab}；A+B 双归属共用同一课程与音频。`;
  const hm = $('#homeCourseMeta'); if (hm) hm.textContent = meta;
  renderPartsList();
  updateOfflineHomeUI();
  const sc = S.samples && S.samples.items ? S.samples.items.length : 0;
  const sp = $('#enterSamples'); if (sp) sp.textContent = `阶段 2/3 只读验收样本 (${sc})`;
}
function partOfflineInfo(part) {
  const s = OFFLINE.status;
  if (!s || !s.supported) return { text: '离线不可用', cls: 'warn', complete: false };
  const p = s.parts && s.parts[part];
  if (!p) return { text: '离线未知', cls: '', complete: false };
  if (p.complete) return { text: '已下载', cls: 'ok', complete: true };
  return { text: p.have ? `部分 ${p.have}/${p.total}` : '未下载', cls: '', complete: false };
}
function renderPartsList() {
  const el = $('#partsList');
  if (!el || !S.stage) return;
  el.innerHTML = S.stage.parts.map(p => {
    const off = partOfflineInfo(p.part);
    const busy = OFFLINE.busy ? ' disabled' : '';
    return `<div class="part-card" data-part="${p.part}">
      <div class="part-head">
        <button class="part-title" data-act="catalog" data-part="${p.part}">第${p.part}部分 · ${escapeHtml(p.title)}</button>
        <span class="part-badge ${off.cls}" data-part-badge="${p.part}">${escapeHtml(off.text)}</span>
      </div>
      <div class="part-counts">共 ${p.total} 条 · 速练 ${p.aEntries}（仅A ${p.aOnly} + 双归属 ${p.ab}）· 精练 ${p.bEntries}（仅B ${p.bOnly} + 双归属 ${p.ab}）</div>
      <div class="part-actions">
        <button class="btn" data-act="practice-A" data-part="${p.part}"${p.aEntries ? '' : ' disabled'}>⚡ 速练本部分 (${p.aEntries})</button>
        <button class="btn" data-act="practice-B" data-part="${p.part}"${p.bEntries ? '' : ' disabled'}>🎧 精练本部分 (${p.bEntries})</button>
        <button class="btn" data-act="radio" data-part="${p.part}">🎧 随身听</button>
        <button class="btn" data-act="${off.complete ? 'del-part' : 'dl-part'}" data-part="${p.part}"${busy}>${off.complete ? '删除离线' : (off.have ? '补全离线' : '下载离线')}</button>
      </div>
    </div>`;
  }).join('');
}
function bindPartsEvents() {
  $('#partsList').addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act, part = Number(b.dataset.part);
    if (act === 'catalog') { openCatalog(part); }
    else if (act === 'practice-A') { S.backTarget = null; openPractice('part-' + part + '-A'); }
    else if (act === 'practice-B') { S.backTarget = null; openPractice('part-' + part + '-B'); }
    else if (act === 'radio') { openRadio('part-' + part); }
    else if (act === 'dl-part') { await downloadPart(part); }
    else if (act === 'del-part') { await deletePart(part); }
  });
}

/* ---------- 课程目录 ---------- */
function openCatalog(part) {
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  S.catalogPart = part;
  S.catalogFilter = 'all';
  S.catalogQuery = '';
  const si = $('#catalogSearch'); if (si) si.value = '';
  setView('catalog');
  $('#appTitle').textContent = '课程目录';
  $('#appSub').textContent = `第一阶段 · 第${part}部分`;
  renderCatalog();
}
function renderCatalog() {
  const part = S.catalogPart;
  const p = S.stage.parts.find(x => x.part === part);
  const all = S.stage.items.filter(x => x.part === part);
  const list = CoreLogic.filterCatalog(all, { module: S.catalogFilter, query: S.catalogQuery });
  $('#catalogTitle').textContent = `第${part}部分 · ${p ? p.title : ''}`;
  $('#catalogCount').textContent = `${list.length} / ${all.length} 条`;
  $$('#catalogFilter .state').forEach(b => b.classList.toggle('on', b.dataset.mod === S.catalogFilter));
  const pa = S.scopes['part-' + part + '-A'] || [], pb = S.scopes['part-' + part + '-B'] || [];
  const ca = $('#catalogPracticeA'), cb = $('#catalogPracticeB');
  ca.textContent = `⚡ 速练本部分 (${pa.length})`; ca.disabled = !pa.length;
  cb.textContent = `🎧 精练本部分 (${pb.length})`; cb.disabled = !pb.length;
  $('#catalogList').innerHTML = list.map(it => `<div class="cat-item">
    <div class="en">${escapeHtml(it.text)}</div>
    <div class="zh">${escapeHtml(it.zh)}</div>
    <div class="cat-meta">
      <span class="tag ${it.module === 'B' ? 'b' : it.module === 'AB' ? 'ab' : ''}">${escapeHtml(moduleLabel(it))}</span>
      <span>${it.id}</span><span>${escapeHtml(RAW_TYPE[it.rawType] || it.rawType)}</span><span>${it.wc} 词</span><span>${itemDuration(it).toFixed(2)}s</span>
    </div>
    <div class="cat-btns">
      <button class="btn" data-act="play" data-res="${escapeHtml(it.audioResId)}">▶ 听美音</button>
      <button class="btn" data-act="train" data-id="${escapeHtml(it.id)}">练这句</button>
    </div>
  </div>`).join('') || '<div class="note">没有匹配的课程。</div>';
}
let previewRes = null;
function stopPreview() {
  try { previewAudio.pause(); previewAudio.currentTime = 0; } catch (e) {}
  previewRes = null;
  $$('#catalogList [data-act="play"]').forEach(b => { b.textContent = '▶ 听美音'; b.classList.remove('primary'); });
}
function bindCatalogEvents() {
  $('#catalogSearch').addEventListener('input', e => { S.catalogQuery = e.target.value || ''; renderCatalog(); });
  $('#catalogFilter').addEventListener('click', e => {
    const b = e.target.closest('.state'); if (!b) return;
    S.catalogFilter = b.dataset.mod || 'all'; renderCatalog();
  });
  $('#catalogPracticeA').addEventListener('click', () => { if (S.catalogPart) { S.backTarget = { view: 'catalog', part: S.catalogPart }; openPractice('part-' + S.catalogPart + '-A'); } });
  $('#catalogPracticeB').addEventListener('click', () => { if (S.catalogPart) { S.backTarget = { view: 'catalog', part: S.catalogPart }; openPractice('part-' + S.catalogPart + '-B'); } });
  $('#catalogRadio').addEventListener('click', () => { if (S.catalogPart) openRadio('part-' + S.catalogPart); });
  $('#catalogOffline').addEventListener('click', () => openOffline());
  $('#catalogList').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || !S.catalogPart) return;
    const act = b.dataset.act;
    if (act === 'play') {
      const resId = b.dataset.res;
      const file = resFile(resId); if (!file) return;
      if (previewRes === resId && !previewAudio.paused) { stopPreview(); return; }
      stopPreview();
      previewAudio.src = audioSrcFor(file);
      previewAudio.playbackRate = 1;
      previewRes = resId;
      b.textContent = '⏸ 停止'; b.classList.add('primary');
      previewAudio.onended = () => stopPreview();
      previewAudio.play().catch(() => stopPreview());
    } else if (act === 'train') {
      const id = b.dataset.id;
      S.backTarget = { view: 'catalog', part: S.catalogPart };
      openPractice('part-' + S.catalogPart, id);
    }
  });
}

/* ---------- 句子训练 ---------- */
function availableHint(name, item) {
  if (!item) return false;
  if (name === 'slow' || name === 'en' || name === 'zh') return true;
  if (name === 'ipa') return !!(item.ipa && item.ipa.us);
  if (name === 'scene') return !!item.sceneHint;
  if (name === 'kw') return Array.isArray(item.keywords) && item.keywords.length > 0;
  if (name === 'chunk') return Array.isArray(item.chunks) && item.chunks.length > 0;
  return false;
}
function updateHintButtons(item) {
  const map = { slowBtn: 'slow', ipaBtn: 'ipa', chunkBtn: 'chunk', sceneBtn: 'scene', kwBtn: 'kw', enBtn: 'en', zhBtn: 'zh' };
  Object.keys(map).forEach(id => {
    const b = document.getElementById(id);
    if (!b) return;
    const ok = availableHint(map[id], item);
    b.disabled = !ok;
    b.title = ok ? '' : '本阶段数据暂未提供该提示（框架已保留，后续补充数据后自动可用）';
  });
}
function renderItem() {
  const item = S.practice.items[S.practice.idx];
  if (!item) return;
  if (recorder && recorder.state === 'recording') stopRec();
  cur = freshState();
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  savePracticePos(S.practice.scopeId, item.id);
  $('#idxText').textContent = `${S.practice.idx + 1} / ${S.practice.items.length}`;
  $('#catText').textContent = moduleLabel(item) + ' · ' + (RAW_TYPE[item.rawType] || item.rawType);
  $('#enText').textContent = item.text;
  $('#zhText').textContent = item.zh || '';
  $('#tipBox').textContent = item.tip || '';
  $('#tipBox').hidden = true;
  $('#textBox').hidden = true;
  $('#hintBox').hidden = true;
  $('#hintBox').innerHTML = '';
  $('#retestRow').hidden = true;
  $('#retestNote').textContent = '';
  $('#listenNote').textContent = '';
  $('#recNote').textContent = '';
  $('#recBtn').textContent = '🎙 开始录音';
  $('#recBtn').classList.remove('recording');
  $('#playMineBtn').disabled = true;
  $('#compareBtn').disabled = true;
  $('#prevBtn').disabled = S.practice.idx === 0;
  $('#nextBtn').disabled = S.practice.idx === S.practice.items.length - 1;
  $$('.state').forEach(b => b.classList.remove('on', 'ok', 'bad'));
  updateHintButtons(item);
  updateAudioState(item);
  warmAround(S.practice.items, S.practice.idx);
  $('#appSub').textContent = `第 ${S.practice.idx + 1} / ${S.practice.items.length} 句 · 仅美音`;
  if (MEM[item.id]) applyRecord(MEM[item.id]);
  storeAll().then(all => {
    const rec = all.find(r => r.id === item.id);
    if (!rec) return;
    MEM[item.id] = rec;
    if (!cur.listen && !cur.hints.length && !cur.retest && !cur.speak) applyRecord(rec);
  }).catch(() => {});
  setTimeout(syncNotes, 0);
}
async function updateAudioState(item) {
  const el = $('#audioState'); if (!el) return;
  const dur = itemDuration(item);
  let cached = false;
  try {
    if ('caches' in window) {
      const c = await caches.open(AUDIO_CACHE);
      const hit = await c.match(new URL(itemAudioFile(item, 'en'), location.href).href);
      cached = !!hit;
    }
  } catch (e) {}
  el.textContent = `美音 Emma · ${dur ? dur.toFixed(2) + 's' : ''}${cached ? ' · 已离线' : ''}`;
  el.className = 'note ' + (cached ? 'ok' : '');
}
function applyRecord(rec) {
  cur.listen = rec.listen || null;
  cur.listenIndependent = rec.listenIndependent;
  cur.hints = (rec.hints || []).slice();
  cur.visibleHints = [];
  cur.retest = rec.retest || null;
  cur.speak = rec.speak || null;
  cur.plays = rec.plays || 0;
  applyHintsUI(); syncButtons(); syncNotes();
}
function applyHintsUI() {
  const item = S.practice.items[S.practice.idx];
  if (!item || !cur) return;
  const h = cur.visibleHints || cur.hints;
  const lines = [];
  if (h.includes('scene') && item.sceneHint) lines.push('场景：' + item.sceneHint);
  if (h.includes('kw') && item.keywords && item.keywords.length) lines.push('关键词：' + item.keywords.join(' / '));
  if (h.includes('chunk') && item.chunks && item.chunks.length) lines.push('语块：' + item.chunks.join('  /  '));
  if (h.includes('ipa') && item.ipa && item.ipa.us) {
    lines.push('美音口语音标：' + item.ipa.us);
    if (item.ipa.note) lines.push('说明：' + item.ipa.note);
  }
  const hb = $('#hintBox');
  if (lines.length) { hb.innerHTML = lines.map(x => '<div>' + escapeHtml(x) + '</div>').join(''); hb.hidden = false; }
  else { hb.hidden = true; hb.innerHTML = ''; }
  const showEn = h.includes('en'), showZh = h.includes('zh');
  $('#textBox').hidden = !(showEn || showZh);
  $('#enText').hidden = !showEn;
  $('#zhText').hidden = !showZh;
  $('#tipBox').hidden = !showZh;
  const map = { slowBtn: 'slow', ipaBtn: 'ipa', chunkBtn: 'chunk', sceneBtn: 'scene', kwBtn: 'kw', enBtn: 'en', zhBtn: 'zh' };
  Object.keys(map).forEach(id => {
    const b = document.getElementById(id);
    if (b) b.classList.toggle('on', h.includes(map[id]));
  });
  // 中文/英文独立显示，避免只按中文不显示
  $('#enText').textContent = item.text;
  $('#zhText').textContent = item.zh || '';
}
function syncButtons() {
  if (!cur) return;
  $$('.state').forEach(b => b.classList.remove('on', 'ok', 'bad'));
  $$('[data-listen]').forEach(b => { if (b.dataset.listen === cur.listen) b.classList.add('on', 'ok'); });
  $$('[data-retest]').forEach(b => { if (b.dataset.retest === cur.retest) b.classList.add('on', cur.retest === 'pass' ? 'ok' : 'bad'); });
  $$('[data-speak]').forEach(b => { if (b.dataset.speak === cur.speak) b.classList.add('on', 'ok'); });
}
function syncNotes() {
  if (!cur) return;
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
}
let saveTimer = null;
function saveCur(immediate) {
  if (!cur || !S.practice.items.length) return;
  const item = S.practice.items[S.practice.idx];
  const rec = {
    id: item.id, text: item.text, zh: item.zh, stageId: item.stageId, part: item.part,
    module: item.module || null, category: moduleLabel(item),
    listen: cur.listen, listenIndependent: cur.listenIndependent,
    hints: cur.hints.slice(), visibleHints: (cur.visibleHints || []).slice(),
    retest: cur.retest, speak: cur.speak, plays: cur.plays || 0,
    updatedAt: new Date().toISOString(),
  };
  MEM[item.id] = rec;
  if (immediate) { storePut(rec); return; }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storePut(rec), 250);
}
async function allRecords() {
  const all = (await storeAll()).slice();
  Object.values(MEM).forEach(r => {
    const i = all.findIndex(x => x.id === r.id);
    if (i >= 0) all[i] = r; else all.push(r);
  });
  return all;
}
function toggleHint(name) {
  if (!cur) return false;
  const item = S.practice.items[S.practice.idx];
  if (!availableHint(name, item)) {
    toast('本阶段数据暂未提供该提示（框架保留，后续补齐数据后可用）');
    return false;
  }
  if (!cur.visibleHints) cur.visibleHints = [];
  const vis = cur.visibleHints.indexOf(name);
  if (vis >= 0) {
    cur.visibleHints.splice(vis, 1);
    applyHintsUI(); saveCur();
    return false;
  }
  cur.visibleHints.push(name);
  if (!cur.hints.includes(name)) cur.hints.push(name);
  applyHintsUI(); saveCur();
  return true;
}
function go(d) {
  const n = S.practice.items.length;
  const ni = Math.min(n - 1, Math.max(0, S.practice.idx + d));
  if (ni === S.practice.idx) return;
  if (recorder && recorder.state === 'recording') stopRec();
  saveCur(true);
  S.practice.idx = ni;
  renderItem();
}
function bindPracticeEvents() {
  $('#playBtn').addEventListener('click', () => { playNormal(currentPracticeRate()); });
  $('#practiceRate').addEventListener('change', e => {
    const v = Number(e.target.value);
    if ([0.7, 0.8, 0.9, 1, 1.1, 1.2].indexOf(v) >= 0) { setPracticeRateUI(v); }
  });
  $('#slowBtn').addEventListener('click', () => {
    if (toggleHint('slow')) playNormal(0.8);
  });
  $('#ipaBtn').addEventListener('click', () => { toggleHint('ipa'); });
  $('#chunkBtn').addEventListener('click', () => { if (toggleHint('chunk')) playChunks(); });
  $('#sceneBtn').addEventListener('click', () => { toggleHint('scene'); });
  $('#kwBtn').addEventListener('click', () => { toggleHint('kw'); });
  $('#enBtn').addEventListener('click', () => { toggleHint('en'); });
  $('#zhBtn').addEventListener('click', () => { toggleHint('zh'); });

  $$('[data-listen]').forEach(b => b.addEventListener('click', () => {
    if (!cur) return;
    cur.listen = b.dataset.listen;
    cur.listenIndependent = cur.hints.length === 0;
    syncButtons(); syncNotes(); saveCur(true);
  }));
  $('#retestBtn').addEventListener('click', () => {
    if (!cur) return;
    $('#textBox').hidden = true; $('#hintBox').hidden = true; $('#tipBox').hidden = true;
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
    cur.speak = b.dataset.speak; syncButtons(); saveCur(true);
  }));
  $('#recBtn').addEventListener('click', () => {
    if (recorder && recorder.state === 'recording') stopRec(); else startRec();
  });
  $('#playMineBtn').addEventListener('click', () => {
    if (!cur || !cur.recUrl) return;
    stopAudio(); recAudio.src = cur.recUrl; recAudio.play().catch(() => {});
  });
  $('#playOrigBtn').addEventListener('click', () => { playNormal(1); });
  $('#compareBtn').addEventListener('click', () => { playOriginalThenMine(); });
  $('#prevBtn').addEventListener('click', () => go(-1));
  $('#nextBtn').addEventListener('click', () => go(1));
  $('#practiceRadioBtn').addEventListener('click', () => {
    if (S.practice.scopeId) openRadio(S.practice.scopeId);
  });
}

/* ---------- 记录 / 导出导入 / 旧记录迁移预览 ---------- */
async function buildBackup() {
  const records = await allRecords();
  return CoreLogic.exportBackup(records, readPracticePos(), readRadioStates(), {
    appVersion: APP_VERSION, courseVersion: S.stage ? S.stage.courseVersion : '', indexVersion: S.stage ? S.stage.indexVersion : null,
  });
}
async function openRecords() {
  const all = await allRecords();
  all.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const sum = $('#recordsSummary');
  sum.textContent = `已记录 ${all.length} 条 · 独立于旧应用（IndexedDB: ${DB_NAME}）` + (all.length ? ` · 最近 ${all[0].updatedAt ? all[0].updatedAt.slice(0, 19).replace('T', ' ') : '—'}` : '');
  const list = $('#recordsList');
  if (!all.length) list.innerHTML = '<div class="rec-item">还没有记录。</div>';
  else {
    const lm = { none: '没听懂', partial: '部分听懂', full: '完全听懂' };
    const sm = { cant: '说不出', unsure: '不太顺', indep: '独立说出' };
    const hm = { slow: '慢速', ipa: '音标', chunk: '分段', scene: '场景', kw: '关键词', en: '英文', zh: '中文' };
    list.innerHTML = all.map(r => {
      const hints = (r.hints || []).map(x => hm[x] || x).join(',') || '无提示';
      const rt = r.retest ? (r.retest === 'pass' ? '复测✓' : '复测✗') : '未复测';
      return `<div class="rec-item"><div class="t">${escapeHtml(r.id)} · ${escapeHtml((r.text || '').slice(0, 42))}</div>` +
        `<div class="m">听力：${lm[r.listen] || '未评'}（${r.listenIndependent ? '独立' : '辅助'}） · ${rt} · 口语：${sm[r.speak] || '未评'} · 提示：${escapeHtml(hints)}</div></div>`;
    }).join('');
  }
  $('#recordsPanel').hidden = false;
}
function showLegacyPreview(payload) {
  const p = CoreLogic.previewLegacyMigration(payload, S.legacyMap || {});
  const el = $('#legacyPreview');
  el.hidden = false;
  const rows = p.rows.slice(0, 80).map(r => `<div class="lp-row"><b>${escapeHtml(r.oldId)}</b> → ` +
    (r.matched ? `<span class="ok">${escapeHtml(r.mappedNewIds.join(', '))}</span>` : '<span class="bad">未匹配新阶段 1 ID</span>') + '</div>').join('');
  el.innerHTML = `<div class="lp-row"><b>仅预览，未写入记录</b> · 识别键：${escapeHtml(p.sourceKeys.join(', ') || '无')}</div>` +
    `<div class="lp-row">旧标记 ${p.totalMarks} 个：可映射 ${p.matchedMarks} 个 → 新阶段 1 课程 ${p.mappedNewIdCount} 条；未匹配 ${p.unmatchedMarks} 个</div>` +
    (p.settingsKeys.length ? `<div class="lp-row">旧设置键：${escapeHtml(p.settingsKeys.join(', '))}</div>` : '') +
    (rows || '<div class="lp-row">没有识别到 ID。</div>') +
    (p.rows.length > 80 ? `<div class="lp-row">…仅显示前 80 条，共 ${p.rows.length} 条</div>` : '');
}
function bindRecordEvents() {
  $('#recordsBtn').addEventListener('click', openRecords);
  $('#closePanel').addEventListener('click', () => { $('#recordsPanel').hidden = true; });
  $('#exportBtn').addEventListener('click', async () => {
    const backup = await buildBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'm1_unified_backup_' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`已导出 ${backup.records.length} 条学习记录（含位置与随身听断点）`);
  });
  $('#importInput').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const parsed = CoreLogic.parseBackupImport(obj);
      for (const r of parsed.records) {
        const norm = Object.assign({}, r);
        await storePut(norm); MEM[norm.id] = norm;
      }
      if (Object.keys(parsed.progress).length) {
        const pos = Object.assign({}, readPracticePos(), parsed.progress);
        writeJsonLS(LS_POS, pos);
      }
      if (Object.keys(parsed.radioStates).length) {
        const st = Object.assign({}, readRadioStates(), parsed.radioStates);
        writeJsonLS(LS_RADIO_STATES, st);
      }
      toast(`已导入 ${parsed.records.length} 条记录` + (parsed.skipped ? `，跳过 ${parsed.skipped} 条` : ''));
      await openRecords();
      if (S.view === 'practice') renderItem();
      if (S.view === 'home') renderHome();
    } catch (err) { toast('导入失败：' + (err.message || err)); }
    e.target.value = '';
  });
  $('#legacyInput').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      showLegacyPreview(obj);
    } catch (err) { toast('旧记录文件解析失败：' + (err.message || err)); }
    e.target.value = '';
  });
  $('#legacySameOriginBtn').addEventListener('click', () => {
    const payload = {}; let any = false;
    ['elp_marks_v1', 'elpv_marks_v1', 'elp_settings_v1', 'elpv_settings_v1'].forEach(k => {
      const raw = localStorage.getItem(k);
      if (raw != null) { try { payload[k] = JSON.parse(raw); any = true; } catch (e) {} }
    });
    if (!any) { toast('本页同源未发现旧应用记录（旧应用在不同端口时请选择旧记录 JSON 预览）'); return; }
    showLegacyPreview(payload);
  });
}

/* ---------- 随身听（仅美音，四模式） ---------- */
const radioAudio = new Audio();
applyPitch(radioAudio);
const R = {
  playing: false, scopeId: 'stage1', items: [], idx: 0, mode: 'en_pause_en', pause: 0, rate: 1,
  enTimes: 2, enPauseTimes: 1, loop: true, unit: 'seq', groupRounds: 1, afterGroup: 'next',
  groupStart: 0, round: 1, sessionActive: false, token: 0, timer: null, resolveWait: null, resolvePlay: null, wake: null,
};
const RADIO_MODE_NAMES = { pure_en: '纯英文', en_pause_en: '英停英', en_zh_en: '英中英', zh_pause_en: '中停英' };
const RADIO_RATES = [0.7, 0.8, 0.9, 1, 1.1, 1.2];
function readRadioStates() { const v = readJsonLS(LS_RADIO_STATES, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function writeRadioStates(m) { writeJsonLS(LS_RADIO_STATES, m); }
function radioScopeIds() {
  const out = ['stage1', 'moduleA', 'moduleB'];
  (S.stage ? S.stage.parts : []).forEach(p => out.push('part-' + p.part));
  out.push('samples');
  return out;
}
function radioPopulateScopes() {
  const sel = $('#radioScope'); if (!sel) return;
  sel.innerHTML = radioScopeIds().map(id => {
    const n = (S.scopes[id] || []).length;
    const label = id === 'stage1' ? `整个第一阶段 (${n})` : CoreLogic.scopeLabel(id, S.stage.parts) + ` (${n})`;
    return `<option value="${id}">${escapeHtml(label)}</option>`;
  }).join('');
}
function radioState() {
  return { unit: R.unit, idx: R.idx, round: R.round, groupStart: R.groupStart, groupRounds: R.groupRounds, afterGroup: R.afterGroup, loop: R.loop, sessionActive: R.sessionActive };
}
function radioGroupAt(i) { return RadioLogic.groupAt(R.items.length, R.unit, R.groupStart, i); }
function radioStop() {
  R.playing = false; R.token++;
  try { radioAudio.pause(); radioAudio.onended = null; radioAudio.currentTime = 0; } catch (e) {}
  if (R.timer) { clearTimeout(R.timer); R.timer = null; }
  if (R.resolveWait) { const f = R.resolveWait; R.resolveWait = null; f(); }
  if (R.resolvePlay) { const f = R.resolvePlay; R.resolvePlay = null; f(); }
  if (R.wake) { try { R.wake.release(); } catch (e) {} R.wake = null; }
  const btn = $('#radioToggle'); if (btn) btn.textContent = '▶ 开始';
}
function radioPlaySrc(src) {
  return new Promise(res => {
    if (!R.playing || !src) return res();
    R.resolvePlay = res;
    const real = audioSrcFor(src);
    if (radioAudio.dataset.src === real) {
      try { radioAudio.currentTime = 0; } catch (e) {}
      try { radioAudio.load(); } catch (e) {}
    } else {
      radioAudio.dataset.src = real; radioAudio.src = real;
    }
    radioAudio.playbackRate = R.rate;
    radioAudio.onended = () => { R.resolvePlay = null; res(); };
    radioAudio.onerror = () => { R.resolvePlay = null; res(); };
    const p = radioAudio.play();
    if (p && p.catch) p.catch(() => { R.resolvePlay = null; res(); });
  });
}
function radioWait(ms) {
  return new Promise(res => { R.resolveWait = res; R.timer = setTimeout(() => { R.resolveWait = null; res(); }, ms); });
}
function radioSyncUI() {
  const set = (sel, val) => { const el = $(sel); if (el) el.value = val; };
  set('#radioScope', R.scopeId);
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
  const it = R.items[R.idx];
  if (!it) return;
  const modeLabel = R.mode === 'pure_en' ? '纯英文'
    : (R.mode === 'en_zh_en' ? `英中英(英${R.enTimes}遍)` : (R.mode === 'en_pause_en' ? `英停英(英${R.enPauseTimes}遍)` : (RADIO_MODE_NAMES[R.mode] || R.mode)));
  const scopeLabel = R.scopeId === 'stage1' ? '整个第一阶段' : CoreLogic.scopeLabel(R.scopeId, S.stage.parts);
  $('#radioIdx').textContent = `${scopeLabel} · 第 ${R.idx + 1} / ${R.items.length} 句 · ${modeLabel} · ${R.rate}x · 美音`;
  const meta = $('#radioMeta');
  if (meta) {
    if (R.unit === 'seq') meta.textContent = `顺序播放 · ${R.loop ? '全部播完后从头循环' : '播完停止'}`;
    else {
      const g = radioGroupAt(R.idx);
      const gName = R.unit === 'one' ? '单句一组' : `5句一组（第${g[0] + 1}–${g[1] + 1}句）`;
      const rounds = R.groupRounds === Infinity ? '无限' : R.groupRounds;
      const tail = R.groupRounds === Infinity ? '本组无限循环' : (R.afterGroup === 'stop' ? '本组后停止' : `自动下一组${R.loop ? ' · 全部播完从头循环' : ''}`);
      meta.textContent = `${gName} · 第 ${R.round} / ${rounds} 遍 · ${tail}`;
    }
  }
  $('#radioText').textContent = it.text;
  $('#radioZh').textContent = it.zh || '';
  radioSyncUI();
  warmAround(R.items, R.idx);
}
function finishRadio(status) {
  R.sessionActive = false; radioStop(); radioSaveState(status); radioRender();
}
function radioAdvance() {
  const res = RadioLogic.advance(radioState(), R.items.length);
  R.idx = res.idx; R.round = res.round;
  if (res.done) { finishRadio(res.done); return false; }
  return true;
}
async function radioLoop() {
  const token = R.token;
  while (R.playing && token === R.token) {
    const it = R.items[R.idx];
    if (!it) break;
    radioRender(); radioSaveState('playing');
    const en = itemAudioFile(it, 'en'), zh = itemAudioFile(it, 'zh');
    const gap = R.pause === 0 ? 0 : 600;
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
  if (R.playing || !R.items.length) return;
  stopAudio();
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  if (R.unit !== 'seq' && !R.sessionActive) { R.groupStart = R.idx; R.round = 1; }
  R.sessionActive = true; R.playing = true; R.token++;
  $('#radioToggle').textContent = '⏸ 暂停';
  if (navigator.wakeLock) { try { navigator.wakeLock.request('screen').then(w => { R.wake = w; }).catch(() => {}); } catch (e) {} }
  radioLoop();
}
function radioToggle() {
  if (R.playing) { radioStop(); if (R.sessionActive) radioSaveState('paused'); }
  else radioStart();
  radioRender();
}
function radioMoveSentence(d) {
  const n = R.items.length; if (!n) return;
  const res = RadioLogic.moveSentence(radioState(), n, d);
  R.idx = res.idx; R.round = res.round;
  if (res.groupStart !== undefined) R.groupStart = res.groupStart;
  if (R.playing) { radioStop(); radioStart(); } else { radioRender(); if (R.sessionActive) radioSaveState('paused'); }
}
function radioJumpGroup(d) {
  const n = R.items.length; if (!n || R.unit === 'seq') return;
  const res = RadioLogic.jumpGroup(radioState(), n, d);
  R.idx = res.idx; R.round = res.round;
  if (res.groupStart !== undefined) R.groupStart = res.groupStart;
  if (R.playing) { radioStop(); radioStart(); } else { radioRender(); if (R.sessionActive) radioSaveState('paused'); }
}
function radioSavePrefs() {
  try {
    localStorage.setItem(LS_RADIO_PREFS, JSON.stringify({
      v: 1, mode: R.mode, unit: R.unit, groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds,
      afterGroup: R.afterGroup, loop: R.loop, pause: R.pause, rate: R.rate, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
    }));
  } catch (e) {}
}
function radioApplyPrefs(obj) {
  const p = obj || {};
  if ([0, 1, 2, 4].indexOf(Number(p.pause)) >= 0) R.pause = Number(p.pause);
  if (RADIO_RATES.indexOf(Number(p.rate)) >= 0) R.rate = Number(p.rate);
  if ([1, 2].indexOf(Number(p.enTimes)) >= 0) R.enTimes = Number(p.enTimes);
  if ([1, 2, 3].indexOf(Number(p.enPauseTimes)) >= 0) R.enPauseTimes = Number(p.enPauseTimes);
  if (typeof p.loop === 'boolean') R.loop = p.loop;
  if (RADIO_MODE_NAMES[p.mode]) R.mode = p.mode;
  if (['seq', 'one', 'five'].indexOf(p.unit) >= 0) R.unit = p.unit;
  if (p.groupRounds === 'inf') R.groupRounds = Infinity;
  else if ([1, 2, 3].indexOf(Number(p.groupRounds)) >= 0) R.groupRounds = Number(p.groupRounds);
  if (p.afterGroup === 'next' || p.afterGroup === 'stop') R.afterGroup = p.afterGroup;
}
function radioLoadPrefs() {
  const p = readJsonLS(LS_RADIO_PREFS, null);
  if (p && typeof p === 'object') radioApplyPrefs(p);
}
function radioApplyState(s, opts) {
  if (!s) return;
  radioApplyPrefs(s);
  const n = Math.max(1, R.items.length || 1);
  if (opts && opts.resetPosition) { R.idx = 0; R.groupStart = 0; R.round = 1; }
  else {
    R.idx = Math.max(0, Math.min(n - 1, Number(s.idx) || 0));
    R.groupStart = (R.unit === 'seq') ? 0 : Math.max(0, Math.min(n - 1, Number(s.groupStart) || 0));
    R.round = Math.max(1, Number(s.round) || 1);
  }
}
function currentRadioSavedState() {
  const all = readRadioStates();
  const s = all[R.scopeId];
  return (s && typeof s === 'object') ? s : null;
}
function radioSaveState(status) {
  if (!R.items.length) return;
  const i = Math.max(0, Math.min(R.items.length - 1, R.idx));
  const it = R.items[i]; if (!it) return;
  const all = readRadioStates();
  all[R.scopeId] = {
    v: 1, scopeId: R.scopeId, status: status, idx: i, id: it.id, groupStart: R.groupStart, round: R.round,
    unit: R.unit, groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds, afterGroup: R.afterGroup,
    mode: R.mode, loop: R.loop, pause: R.pause, rate: R.rate, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
    updatedAt: new Date().toISOString(),
  };
  writeRadioStates(all);
}
function radioShowResume() {
  const box = $('#resumeBox'); if (!box) return;
  const s = currentRadioSavedState();
  if (!s || R.playing || !R.items.length) { box.hidden = true; return; }
  const txt = $('#resumeText'), cont = $('#resumeBtn'), fresh = $('#resumeFreshBtn');
  const idx = Math.max(0, Math.min(R.items.length - 1, Number(s.idx) || 0));
  const modeName = RADIO_MODE_NAMES[s.mode] || s.mode;
  const roundInfo = s.unit === 'seq' ? '顺序播放' : `${s.unit === 'one' ? '单句一组' : '5句一组'} · 第 ${s.round}/${s.groupRounds === 'inf' ? '无限' : s.groupRounds} 遍`;
  const pos = `第 ${idx + 1} 句（${roundInfo}）`;
  if (s.status === 'group_done') { txt.textContent = `上次：本组已播放完成 · ${pos} · ${modeName}`; cont.hidden = false; cont.textContent = '↻ 重听本组'; }
  else if (s.status === 'all_done') { txt.textContent = `上次：已全部播放完成 · ${pos} · ${modeName}`; cont.hidden = true; }
  else { txt.textContent = `上次：${pos} · ${modeName}`; cont.hidden = false; cont.textContent = '▶ 继续上次'; }
  fresh.textContent = s.status === 'all_done' ? '▶ 从头开始' : '从头开始';
  box.hidden = false;
}
function loadRadioScope(scopeId) {
  const wasPlaying = R.playing;
  if (wasPlaying) radioStop();
  R.scopeId = scopeId;
  R.items = S.scopes[scopeId] || [];
  R.sessionActive = false; R.idx = 0; R.groupStart = 0; R.round = 1;
  // 全局偏好先加载，再用该范围保存的断点覆盖
  const prefs = readJsonLS(LS_RADIO_PREFS, null); if (prefs) radioApplyPrefs(prefs);
  const saved = currentRadioSavedState();
  if (saved) radioApplyState(saved, { resetPosition: false });
  const sel = $('#radioScope');
  if (sel && !Array.from(sel.options).some(o => o.value === scopeId)) {
    const o = document.createElement('option');
    o.value = scopeId;
    o.textContent = CoreLogic.scopeLabel(scopeId, S.stage.parts) + ` (${R.items.length})`;
    sel.appendChild(o);
  }
  $('#radioScope').value = scopeId;
  radioRender();
  radioShowResume();
  if (wasPlaying && R.items.length) radioStart();
}
function openRadio(scopeId) {
  if (!scopeId || !S.scopes[scopeId]) scopeId = 'stage1';
  stopPreview();
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  $('#radioPanel').hidden = false;
  loadRadioScope(scopeId);
}
function closeRadio() {
  radioStop();
  if (R.sessionActive) radioSaveState('paused');
  $('#radioPanel').hidden = true;
}
function bindRadioEvents() {
  radioLoadPrefs();
  $('#enterRadio').addEventListener('click', () => openRadio('stage1'));
  $('#closeRadio').addEventListener('click', closeRadio);
  $('#radioScope').addEventListener('change', e => { loadRadioScope(e.target.value); });
  $('#radioToggle').addEventListener('click', radioToggle);
  $('#radioPrev').addEventListener('click', () => radioMoveSentence(-1));
  $('#radioNext').addEventListener('click', () => radioMoveSentence(1));
  $('#radioPrevGroup').addEventListener('click', () => radioJumpGroup(-1));
  $('#radioNextGroup').addEventListener('click', () => radioJumpGroup(1));
  $('#resumeBtn').addEventListener('click', () => {
    const s = currentRadioSavedState(); if (!s) return;
    radioApplyState(s, { resetPosition: false });
    if (s.status === 'group_done') { if (R.unit !== 'seq') { R.idx = radioGroupAt(R.idx)[0]; R.round = 1; } R.sessionActive = true; }
    else R.sessionActive = true;
    $('#resumeBox').hidden = true;
    radioSyncUI(); radioRender(); radioStart();
  });
  $('#resumeFreshBtn').addEventListener('click', () => {
    const s = currentRadioSavedState();
    if (s) radioApplyState(s, { resetPosition: true });
    else { R.idx = 0; R.groupStart = 0; R.round = 1; }
    R.sessionActive = false; $('#resumeBox').hidden = true;
    radioSyncUI(); radioRender(); radioStart();
  });
  $$('#radioModes .state').forEach(b => b.addEventListener('click', () => {
    const m = b.dataset.rm; if (!RADIO_MODE_NAMES[m] || R.mode === m) return;
    R.mode = m; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioUnits .state').forEach(b => b.addEventListener('click', () => {
    const u = b.dataset.unit;
    if (['seq', 'one', 'five'].indexOf(u) < 0 || R.unit === u) return;
    const wasPlaying = R.playing; if (wasPlaying) radioStop();
    R.unit = u; R.sessionActive = false; R.round = 1;
    R.groupStart = (u === 'seq') ? 0 : R.idx;
    radioSavePrefs(); if (wasPlaying) radioStart(); else radioRender();
  }));
  $$('#radioRounds .state').forEach(b => b.addEventListener('click', () => {
    R.groupRounds = b.dataset.rounds === 'inf' ? Infinity : (Number(b.dataset.rounds) || 1);
    if (R.groupRounds !== Infinity && R.unit !== 'seq' && R.round > R.groupRounds) { R.round = 1; R.idx = radioGroupAt(R.idx)[0]; }
    radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioAfter .state').forEach(b => b.addEventListener('click', () => {
    R.afterGroup = b.dataset.after === 'stop' ? 'stop' : 'next'; radioSavePrefs(); radioRender();
  }));
  $('#radioPause').addEventListener('change', e => { const v = Number(e.target.value); R.pause = ([0, 1, 2, 4].indexOf(v) >= 0) ? v : 1; radioSavePrefs(); radioRender(); });
  $('#radioRate').addEventListener('change', e => { const v = Number(e.target.value); R.rate = RADIO_RATES.indexOf(v) >= 0 ? v : 1; try { radioAudio.playbackRate = R.rate; } catch (err) {} radioSavePrefs(); radioRender(); });
  $('#radioEnTimes').addEventListener('change', e => { R.enTimes = Number(e.target.value) === 1 ? 1 : 2; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); });
  $('#radioEnPauseTimes').addEventListener('change', e => { const v = Number(e.target.value); R.enPauseTimes = ([1, 2, 3].indexOf(v) >= 0) ? v : 1; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); });
  $('#radioLoop').addEventListener('change', e => { R.loop = e.target.checked; radioSavePrefs(); radioRender(); });
}

/* ---------- 听写训练（横线直填，逐字母自动跳格；无语音识别） ---------- */
const dictAudio = new Audio();
applyPitch(dictAudio);
const D = { open: false, idx: 0, session: null, rate: 1, plays: 0, done: false, playing: false, token: 0, sel: 0, partialText: '', lastInput: '', flashIdx: -1, flashTimer: null, wasFocused: false };
const DICT_MSG_DEFAULT = '点横线直接打字，打对自动跳下一格；错误会清空这一格';
function dictItem() { return S.practice.items[D.idx]; }
function dictInputEl() { return $('#dictInput'); }
function dictStopAudio() {
  D.token++; D.playing = false;
  try { dictAudio.pause(); dictAudio.onended = null; dictAudio.currentTime = 0; } catch (e) {}
  const b = $('#dictPlay'); if (b) b.textContent = '🔊 播放原声';
}
function dictFirstUnfilledFrom(from) {
  const s = D.session; if (!s) return -1;
  const n = s.filled.length; if (!n) return -1;
  const start = (typeof from === 'number' && from >= 0) ? from : -1;
  for (let k = 1; k <= n; k++) { const i = (start + k + n) % n; if (!s.filled[i]) return i; }
  return -1;
}
function dictFindTarget(word) {
  const s = D.session; if (!s) return -1;
  const key = DictationLogic.typingForm(word); if (!key) return -1;
  if (D.sel >= 0 && D.sel < s.filled.length && !s.filled[D.sel] && s.keys[D.sel] === key) return D.sel;
  for (let i = 0; i < s.keys.length; i++) if (!s.filled[i] && s.keys[i] === key) return i;
  return -1;
}
function dictRenderHeader() {
  const it = dictItem(); if (!it || !D.session) return;
  const st = DictationLogic.stats(D.session);
  $('#dictIdx').textContent = `第 ${D.idx + 1} / ${S.practice.items.length} 句 · 已填 ${st.filled} / ${st.total} 词`;
  $('#dictPlays').textContent = `已听 ${D.plays} 遍`;
  $('#dictPrev').disabled = D.idx === 0;
  $('#dictNext').disabled = D.idx === S.practice.items.length - 1;
  $('#dictDoneNext').disabled = D.idx === S.practice.items.length - 1;
  $$('#dictRateRow .state').forEach(b => b.classList.toggle('on', Number(b.dataset.dr) === D.rate));
  if (D.done) {
    $('#dictDoneStats').innerHTML = `独立听出：<b>${st.self}</b> / ${st.total} 词<br>提示获得：${st.hint} 词　显示答案：${st.answer} 词<br>原声播放：${D.plays} 遍`;
  }
}
function dictRenderLines() {
  const wrap = $('#dictLines'); if (!wrap) return;
  wrap.innerHTML = '';
  const s = D.session; if (!s) return;
  s.lines.forEach(range => {
    const line = document.createElement('div'); line.className = 'dict-line';
    for (let i = range[0]; i < range[1]; i++) {
      const sp = document.createElement('span');
      const f = s.filled[i];
      if (f) { sp.className = 'dict-word w-' + f.source; sp.textContent = s.words[i]; }
      else if (i === D.sel) {
        sp.className = 'dict-word sel' + (D.partialText ? ' typing' : '');
        sp.textContent = D.partialText || '';
        const caret = document.createElement('span'); caret.className = 'dict-caret'; sp.appendChild(caret);
      } else { sp.className = 'dict-word blank'; sp.textContent = ''; }
      if (D.flashIdx === i) sp.classList.add('flash-bad');
      sp.dataset.i = String(i);
      line.appendChild(sp);
    }
    wrap.appendChild(line);
  });
  if (D.sel >= 0) {
    const selEl = wrap.querySelector('.dict-word.sel');
    if (selEl && selEl.scrollIntoView) { try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }
}
function dictUpdateTools() {
  const s = D.session; if (!s) return;
  const st = DictationLogic.stats(s);
  $('#dictToolsRow').hidden = D.done;
  $('#dictMsg').hidden = D.done;
  $('#dictHint').disabled = D.done || st.unfilled === 0;
  $('#dictReveal').disabled = D.done || st.unfilled === 0;
  $('#dictKeyBtn').disabled = D.done;
}
function dictBlur() {
  const el = dictInputEl(); if (el) { try { el.blur(); } catch (e) {} }
  D.lastInput = '';
  setTimeout(dictFitKeyboard, 100);
}
function dictShowDone(kind) {
  if (D.done) return;
  D.done = true;
  const it = dictItem(); const st = DictationLogic.stats(D.session);
  $('#dictDoneTitle').textContent = kind === 'reveal' ? '答案已显示' : '🎉 听写完成';
  $('#dictDoneEn').textContent = it.text;
  $('#dictDoneZh').textContent = it.zh || '';
  $('#dictDoneStats').innerHTML = `独立听出：<b>${st.self}</b> / ${st.total} 词<br>提示获得：${st.hint} 词　显示答案：${st.answer} 词<br>原声播放：${D.plays} 遍`;
  $('#dictDone').hidden = false;
  D.wasFocused = false; dictBlur(); dictUpdateTools(); dictRenderHeader();
  const body = $('#dictBody'); if (body) body.scrollTop = 0;
}
function dictFlashCell(i) {
  D.flashIdx = i;
  if (D.flashTimer) clearTimeout(D.flashTimer);
  D.flashTimer = setTimeout(() => { D.flashIdx = -1; D.flashTimer = null; dictRenderLines(); }, 380);
}
function dictClearInput() { D.partialText = ''; D.lastInput = ''; const el = dictInputEl(); if (el) el.value = ''; }
function dictStartSentence(i) {
  const n = S.practice.items.length; if (!n) return;
  D.idx = Math.max(0, Math.min(n - 1, i));
  const it = dictItem();
  D.session = DictationLogic.createSession(it.text, it.chunks);
  D.plays = 0; D.done = false; D.playing = false; D.sel = 0; D.partialText = ''; D.lastInput = ''; D.flashIdx = -1;
  if (D.flashTimer) { clearTimeout(D.flashTimer); D.flashTimer = null; }
  dictStopAudio(); dictBlur();
  $('#dictDone').hidden = true;
  const msg = $('#dictMsg'); if (msg) { msg.textContent = DICT_MSG_DEFAULT; msg.className = 'note'; }
  const body = $('#dictBody'); if (body) body.scrollTop = 0;
  enqueueBlob(itemAudioFile(it, 'en'));
  dictRenderLines(); dictUpdateTools(); dictRenderHeader();
  const pb = $('#dictPlay'); if (pb) pb.textContent = '🔊 播放原声';
}
function dictPlay() {
  const it = dictItem(); if (!it || !D.open) return;
  dictStopAudio();
  const token = ++D.token;
  const real = audioSrcFor(itemAudioFile(it, 'en'));
  if (dictAudio.dataset.src === real) {
    try { dictAudio.currentTime = 0; } catch (e) {}
    try { dictAudio.load(); } catch (e) {}
  } else { dictAudio.dataset.src = real; dictAudio.src = real; }
  dictAudio.playbackRate = D.rate;
  D.plays++; D.playing = true;
  $('#dictPlay').textContent = '🔊 播放中…';
  dictRenderHeader();
  dictAudio.onended = () => { if (token !== D.token) return; D.playing = false; $('#dictPlay').textContent = '🔊 再听一遍'; };
  dictAudio.onerror = () => { if (token !== D.token) return; D.playing = false; $('#dictPlay').textContent = '🔊 播放原声'; };
  const p = dictAudio.play();
  if (p && p.catch) p.catch(() => { if (token !== D.token) return; D.playing = false; $('#dictPlay').textContent = '🔊 播放原声'; });
}
function dictProcessBulk(text) {
  const s = D.session; if (!s || D.done) return { ok: 0, bad: [] };
  const tokens = DictationLogic.splitInput(text);
  let ok = 0; const bad = [];
  for (let k = 0; k < tokens.length; k++) {
    const norm = DictationLogic.normalizeWord(tokens[k]); if (!norm) continue;
    const prevSel = D.sel;
    const hit = dictFindTarget(norm);
    if (hit >= 0) {
      s.filled[hit] = { source: 'self' }; ok++;
      if (hit === prevSel || (prevSel >= 0 && s.filled[prevSel]) || prevSel < 0) D.sel = dictFirstUnfilledFrom(hit);
    } else bad.push(tokens[k]);
  }
  const msg = $('#dictMsg');
  if (ok && bad.length) { msg.textContent = `✓ 填对 ${ok} 个；未匹配：${bad.join(' ')}`; msg.className = 'note warn'; }
  else if (ok) { msg.textContent = `✓ 填对 ${ok} 个词`; msg.className = 'note ok'; }
  else if (bad.length) { msg.textContent = `未匹配：${bad.join(' ')}`; msg.className = 'note warn'; if (D.sel >= 0) dictFlashCell(D.sel); }
  dictClearInput(); dictRenderLines(); dictRenderHeader(); dictUpdateTools();
  if (DictationLogic.isComplete(s)) dictShowDone('done');
  return { ok: ok, bad: bad };
}
function dictTypeLetter(rawCh) {
  const s = D.session; if (!s || D.done) return;
  const c = String(rawCh || '').toLowerCase();
  const el = dictInputEl();
  if (!/^[a-z0-9]$/.test(c)) { if (el) el.value = D.partialText; return; }
  if (D.sel < 0 || D.sel >= s.filled.length || s.filled[D.sel]) { D.sel = dictFirstUnfilledFrom(D.sel >= 0 ? D.sel : -1); D.partialText = ''; }
  if (D.sel < 0) return;
  const nextBuf = D.partialText + c;
  const selUnfilled = D.sel >= 0 && !s.filled[D.sel];
  const selIsPrefix = selUnfilled && s.keys[D.sel].indexOf(nextBuf) === 0;
  let anyPrefix = false;
  for (let i = 0; i < s.keys.length; i++) if (!s.filled[i] && s.keys[i].indexOf(nextBuf) === 0) { anyPrefix = true; break; }
  const msg = $('#dictMsg');
  if (!anyPrefix) {
    const prevSel = D.sel; D.partialText = ''; D.lastInput = ''; if (el) el.value = '';
    msg.textContent = '这个字母不对，这一格已清零，请再听一次'; msg.className = 'note warn';
    if (prevSel >= 0) dictFlashCell(prevSel);
    dictRenderLines(); dictRenderHeader(); return;
  }
  let completeIdx = -1;
  if (selIsPrefix) { if (s.keys[D.sel] === nextBuf) completeIdx = D.sel; }
  else { for (let i = 0; i < s.keys.length; i++) if (!s.filled[i] && s.keys[i] === nextBuf) { completeIdx = i; break; } }
  if (completeIdx >= 0) {
    const s2 = D.session; const prevSel = D.sel;
    s2.filled[completeIdx] = { source: 'self' };
    const word = s2.words[completeIdx];
    if (completeIdx === prevSel || (prevSel >= 0 && s2.filled[prevSel]) || prevSel < 0) D.sel = dictFirstUnfilledFrom(completeIdx);
    D.partialText = ''; D.lastInput = ''; if (el) el.value = '';
    msg.textContent = `✓ 填对：${word}`; msg.className = 'note ok';
    dictRenderLines(); dictRenderHeader(); dictUpdateTools();
    if (DictationLogic.isComplete(s2)) dictShowDone('done');
    return;
  }
  D.partialText = nextBuf; D.lastInput = nextBuf; if (el) el.value = nextBuf;
  msg.textContent = ''; msg.className = 'note';
  dictRenderLines(); dictRenderHeader();
}
function dictHandleInput(e) {
  const el = e.target;
  if (!D.open || D.done || !D.session) { el.value = ''; return; }
  const cur = el.value || '', prev = D.lastInput || '';
  const appended = cur.indexOf(prev) === 0 ? cur.slice(prev.length) : cur;
  if (/\s/.test(appended) || appended.length > 1) {
    if (!cur.trim()) { dictClearInput(); dictRenderLines(); return; }
    dictProcessBulk(cur); return;
  }
  if (cur.length < prev.length) { D.lastInput = cur; D.partialText = cur; dictRenderLines(); dictRenderHeader(); return; }
  if (appended.length === 1) { D.lastInput = cur; dictTypeLetter(appended); }
}
function dictFitKeyboard() {
  const panel = $('#dictPanel'); if (!panel || panel.hidden) return;
  const pin = panel.querySelector('.dict-in'); const vv = window.visualViewport;
  if (vv && vv.height && vv.height < window.innerHeight - 80) {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    panel.style.paddingBottom = kb + 'px';
    pin.style.height = Math.max(260, vv.height - 12) + 'px';
  } else { panel.style.paddingBottom = ''; pin.style.height = ''; }
}
function dictFocusInput() {
  const s = D.session; if (!s || D.done) return;
  if (D.sel < 0 || s.filled[D.sel]) {
    D.sel = dictFirstUnfilledFrom(D.sel >= 0 ? D.sel : -1);
    D.partialText = ''; D.lastInput = ''; const el0 = dictInputEl(); if (el0) el0.value = '';
    dictRenderLines(); dictRenderHeader();
  }
  const el = dictInputEl(); if (!el) return;
  D.lastInput = el.value || '';
  try { el.focus(); } catch (e) {}
  setTimeout(dictFitKeyboard, 250);
  setTimeout(() => { const selEl = document.querySelector('#dictLines .dict-word.sel'); if (selEl && selEl.scrollIntoView) { try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {} } }, 260);
}
function dictKeepFocus() { if (!(D.wasFocused && D.open && !D.done)) return; const el = dictInputEl(); if (el) { try { el.focus(); } catch (e) {} } }
function dictSelectCell(i) {
  const s = D.session; if (!s || D.done) return;
  if (i < 0 || i >= s.filled.length || s.filled[i]) return;
  if (D.sel !== i) { D.sel = i; const el = dictInputEl(); if (el) el.value = ''; D.partialText = ''; D.lastInput = ''; }
  dictRenderLines(); dictRenderHeader(); dictFocusInput();
}
function dictOpen() {
  if (!S.practice.items.length) return;
  if (R.playing) { radioStop(); if (R.sessionActive) radioSaveState('paused'); radioRender(); }
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  D.open = true; D.rate = 1;
  $('#dictPanel').hidden = false;
  dictStartSentence(S.practice.idx);
  dictFitKeyboard();
}
function dictClose() {
  dictStopAudio();
  D.open = false; dictBlur();
  $('#dictPanel').hidden = true; $('#dictPanel').style.paddingBottom = '';
  const pin = $('#dictPanel').querySelector('.dict-in'); if (pin) pin.style.height = '';
  if (S.practice.idx !== D.idx) { S.practice.idx = D.idx; renderItem(); }
}
function bindDictEvents() {
  $('#dictBtn').addEventListener('click', dictOpen);
  $('#closeDict').addEventListener('click', dictClose);
  $('#dictPlay').addEventListener('click', () => { dictPlay(); dictKeepFocus(); });
  $('#dictReplay').addEventListener('click', () => { dictPlay(); dictKeepFocus(); });
  $('#dictKeyBtn').addEventListener('click', () => { dictFocusInput(); });
  document.addEventListener('pointerdown', e => { if (D.open) D.wasFocused = (document.activeElement === dictInputEl()); }, true);
  ['#dictPlay', '#dictReplay', '#dictHint', '#dictReveal'].forEach(sel => {
    const b = $(sel); if (b) b.addEventListener('mousedown', e => { if (D.open && document.activeElement === dictInputEl()) e.preventDefault(); });
  });
  $$('#dictRateRow .state').forEach(b => b.addEventListener('mousedown', e => { if (D.open && document.activeElement === dictInputEl()) e.preventDefault(); }));
  $('#dictLines').addEventListener('click', e => {
    const el = e.target && e.target.closest ? e.target.closest('.dict-word') : null; if (!el) return;
    const idx = Number(el.dataset.i); if (!isNaN(idx)) dictSelectCell(idx);
  });
  $('#dictInput').addEventListener('input', dictHandleInput);
  $('#dictInput').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ' || e.code === 'Space') e.preventDefault(); });
  $('#dictInput').addEventListener('focus', () => {
    setTimeout(dictFitKeyboard, 280);
    setTimeout(() => { const selEl = document.querySelector('#dictLines .dict-word.sel'); if (selEl && selEl.scrollIntoView) { try { selEl.scrollIntoView({ block: 'nearest' }); } catch (e) {} } }, 300);
  });
  $('#dictInput').addEventListener('blur', () => { setTimeout(dictFitKeyboard, 150); });
  if (window.visualViewport) { window.visualViewport.addEventListener('resize', dictFitKeyboard); window.visualViewport.addEventListener('scroll', dictFitKeyboard); }
  $('#dictHint').addEventListener('click', () => {
    if (!D.session || D.done) return;
    const i = DictationLogic.hintOne(D.session); if (i < 0) return;
    if (D.sel === i || (D.sel >= 0 && D.session.filled[D.sel])) { D.sel = dictFirstUnfilledFrom(i); dictClearInput(); }
    $('#dictMsg').textContent = `已提示第 ${i + 1} 个词（橙色）`; $('#dictMsg').className = 'note warn';
    dictRenderLines(); dictRenderHeader(); dictUpdateTools();
    if (DictationLogic.isComplete(D.session)) dictShowDone('done');
    dictKeepFocus();
  });
  $('#dictReveal').addEventListener('click', () => {
    if (!D.session || D.done) return;
    DictationLogic.revealAll(D.session);
    dictClearInput(); dictRenderLines(); dictRenderHeader(); dictUpdateTools(); dictShowDone('reveal');
  });
  $('#dictPrev').addEventListener('click', () => { if (D.idx > 0) dictStartSentence(D.idx - 1); });
  $('#dictNext').addEventListener('click', () => { if (D.idx < S.practice.items.length - 1) dictStartSentence(D.idx + 1); });
  $('#dictDoneNext').addEventListener('click', () => { if (D.idx < S.practice.items.length - 1) dictStartSentence(D.idx + 1); });
  $('#dictRedo').addEventListener('click', () => dictStartSentence(D.idx));
  $$('#dictRateRow .state').forEach(b => b.addEventListener('click', () => {
    D.rate = Number(b.dataset.dr) || 1; try { dictAudio.playbackRate = D.rate; } catch (e) {} dictRenderHeader(); dictKeepFocus();
  }));
}

/* ---------- 离线资源（Cache Storage） ---------- */
const OFFLINE = { busy: false, status: null };
function offlineSupported() { return ('caches' in window); }
function partResourceIds(part) {
  const p = S.stage && S.stage.parts.find(x => x.part === part);
  if (!p) return [];
  const out = [], seen = {};
  (p.enResIds || []).concat(p.zhResIds || []).forEach(id => { if (id && !seen[id]) { seen[id] = true; out.push(id); } });
  return out;
}
function allStageResourceIds() {
  const out = [], seen = {};
  (S.stage ? S.stage.items : []).forEach(it => {
    [it.audioResId, it.zhResId].forEach(id => { if (id && !seen[id]) { seen[id] = true; out.push(id); } });
  });
  return out;
}
function urlForRes(id) { const r = resourceFor(id); return r ? new URL(r.file, location.href).href : ''; }
async function cachedUrlSet() {
  if (!offlineSupported()) return null;
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  return new Set(keys.map(r => r.url));
}
async function computeOfflineStatus() {
  if (!offlineSupported()) return { supported: false, parts: {}, all: { complete: false, have: 0, total: 0 } };
  let set;
  try { set = await cachedUrlSet(); } catch (e) { return { supported: false, parts: {}, all: { complete: false, have: 0, total: 0 } }; }
  const parts = {};
  (S.stage ? S.stage.parts : []).forEach(p => {
    const ids = partResourceIds(p.part);
    let have = 0;
    ids.forEach(id => { if (set.has(urlForRes(id))) have++; });
    parts[p.part] = { total: ids.length, have: have, complete: ids.length > 0 && have === ids.length };
  });
  const allIds = allStageResourceIds();
  let allHave = 0; allIds.forEach(id => { if (set.has(urlForRes(id))) allHave++; });
  return { supported: true, parts: parts, all: { total: allIds.length, have: allHave, complete: allIds.length > 0 && allHave === allIds.length } };
}
function updateOfflineHomeUI() {
  const el = $('#homeOfflineSummary'); if (!el || !S.stage) return;
  const s = OFFLINE.status;
  if (!s) { el.textContent = '离线状态检查中…'; el.className = 'offline-pill'; return; }
  if (!s.supported) { el.textContent = '当前环境不支持离线缓存'; el.className = 'offline-pill warn'; return; }
  const st = S.stage.stats;
  if (s.all.complete) { el.textContent = `已下载整个第一阶段离线包（英文 ${CoreLogic.formatBytes(st.enBytes)} + 中文 ${CoreLogic.formatBytes(st.zhBytes)}）`; el.className = 'offline-pill ok'; return; }
  const doneParts = Object.values(s.parts).filter(p => p.complete).length;
  el.textContent = `离线：已完整下载 ${doneParts} / ${S.stage.parts.length} 部分 · 音频资源 ${s.all.have} / ${s.all.total}`;
  el.className = 'offline-pill ' + (doneParts ? 'ok' : '');
}
async function refreshOfflineStatus() {
  OFFLINE.status = await computeOfflineStatus();
  if (S.view === 'home') { renderPartsList(); }
  updateOfflineHomeUI();
  if (!$('#offlinePanel').hidden) renderOfflinePanel();
}
function renderOfflinePanel() {
  const s = OFFLINE.status;
  const sum = $('#offlineSummary');
  if (!s || !s.supported) { sum.textContent = '当前环境不支持 Cache Storage 离线缓存。'; }
  else {
    sum.innerHTML = `<b>第一阶段离线状态</b>：英文 ${CoreLogic.formatBytes(S.stage.stats.enBytes)} + 中文 ${CoreLogic.formatBytes(S.stage.stats.zhBytes)}<br>` +
      `整个第一阶段：已缓存 ${s.all.have} / ${s.all.total} 个音频文件（${s.all.complete ? '已完整离线' : '未完整离线'}）`;
  }
  const list = $('#offlinePartsList');
  list.innerHTML = (S.stage ? S.stage.parts : []).map(p => {
    const st = (s && s.parts && s.parts[p.part]) || { total: 0, have: 0, complete: false };
    const label = st.complete ? '已下载' : st.have ? `部分 ${st.have}/${st.total}` : '未下载';
    const cls = st.complete ? 'ok' : '';
    return `<div class="offline-row">
      <div class="ol-title">第${p.part}部分 · ${escapeHtml(p.title)}<div class="ol-sub">${p.total} 句 · ${st.total} 个音频文件 · ${label}</div></div>
      <button class="btn" data-odl="${p.part}" ${OFFLINE.busy ? 'disabled' : ''}>${st.complete ? '删除' : (st.have ? '补全' : '下载')}</button>
    </div>`;
  }).join('');
  $('#downloadAllBtn').disabled = OFFLINE.busy;
  $('#deleteAllBtn').disabled = OFFLINE.busy;
}
function setOfflineProgress(text) { const el = $('#offlineProgress'); if (el) el.textContent = text || ''; }
async function downloadResIds(resIds, onProgress) {
  if (!offlineSupported()) throw new Error('当前环境不支持离线缓存');
  const cache = await caches.open(AUDIO_CACHE);
  const urls = Array.from(new Set(resIds.map(urlForRes).filter(Boolean)));
  const existing = new Set((await cache.keys()).map(r => r.url));
  const todo = urls.filter(u => !existing.has(u));
  if (!todo.length) { onProgress(0, 0); return 0; }
  let done = 0, errors = 0;
  const total = todo.length;
  const worker = async () => {
    while (todo.length) {
      const u = todo.shift();
      try {
        const res = await fetch(u, { cache: 'no-store' });
        if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '?'));
        await cache.put(u, res.clone());
      } catch (e) { errors++; }
      done++;
      onProgress(done, total);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (errors) throw new Error(`${errors} 个音频下载失败`);
  return total;
}
async function downloadPart(part) {
  if (OFFLINE.busy) { toast('正在下载离线资源，请稍候'); return; }
  const ids = partResourceIds(part);
  OFFLINE.busy = true; renderPartsList(); if (!$('#offlinePanel').hidden) renderOfflinePanel();
  setOfflineProgress(`第${part}部分：准备下载…`);
  try {
    const n = await downloadResIds(ids, (done, total) => {
      const t = total ? `第${part}部分下载中 ${done}/${total}` : `第${part}部分已全部离线`;
      setOfflineProgress(t);
      const b = document.querySelector(`[data-part-badge="${part}"]`); if (b) b.textContent = total ? `下载中 ${done}/${total}` : '已下载';
    });
    toast(n ? `第${part}部分离线下载完成` : `第${part}部分已经离线`);
  } catch (e) { toast('下载失败：' + (e.message || e)); setOfflineProgress('下载失败：' + (e.message || e)); }
  finally { OFFLINE.busy = false; await refreshOfflineStatus(); if (!$('#offlinePanel').hidden) renderOfflinePanel(); }
}
async function deletePart(part) {
  if (OFFLINE.busy) { toast('正在处理离线资源，请稍候'); return; }
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  OFFLINE.busy = true; renderPartsList(); if (!$('#offlinePanel').hidden) renderOfflinePanel();
  try {
    const cache = await caches.open(AUDIO_CACHE);
    const own = new Set(partResourceIds(part));
    const other = new Set();
    S.stage.parts.forEach(p => { if (p.part !== part) partResourceIds(p.part).forEach(id => other.add(id)); });
    let n = 0;
    for (const id of own) {
      if (other.has(id)) continue; // 仍被其他部分共用的音频不删除
      if (await cache.delete(urlForRes(id))) n++;
    }
    toast(`已删除第${part}部分离线文件 ${n} 个` + (own.size - n > 0 ? '（共用音频保留）' : ''));
  } catch (e) { toast('删除失败：' + (e.message || e)); }
  finally { OFFLINE.busy = false; await refreshOfflineStatus(); }
}
async function downloadAll() {
  if (OFFLINE.busy) { toast('正在下载离线资源，请稍候'); return; }
  OFFLINE.busy = true; renderPartsList(); renderOfflinePanel();
  setOfflineProgress('整个第一阶段：准备下载…');
  try {
    const n = await downloadResIds(allStageResourceIds(), (done, total) => setOfflineProgress(total ? `整个第一阶段下载中 ${done}/${total}` : '整个第一阶段已全部离线'));
    toast(n ? '整个第一阶段离线下载完成' : '整个第一阶段已经离线');
  } catch (e) { toast('下载失败：' + (e.message || e)); setOfflineProgress('下载失败：' + (e.message || e)); }
  finally { OFFLINE.busy = false; await refreshOfflineStatus(); }
}
async function deleteAllOffline() {
  if (OFFLINE.busy) return;
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  OFFLINE.busy = true; renderPartsList(); renderOfflinePanel();
  try { await caches.delete(AUDIO_CACHE); toast('已删除全部离线音频缓存'); }
  catch (e) { toast('删除失败：' + (e.message || e)); }
  finally { OFFLINE.busy = false; await refreshOfflineStatus(); }
}
function openOffline() {
  $('#offlinePanel').hidden = false;
  $('#offlineProgress').textContent = '';
  renderOfflinePanel();
  refreshOfflineStatus();
}
function bindOfflineEvents() {
  $('#offlineBtn').addEventListener('click', openOffline);
  $('#closeOffline').addEventListener('click', () => { $('#offlinePanel').hidden = true; });
  $('#downloadAllBtn').addEventListener('click', downloadAll);
  $('#deleteAllBtn').addEventListener('click', deleteAllOffline);
  $('#offlinePartsList').addEventListener('click', e => {
    const b = e.target.closest('[data-odl]'); if (!b) return;
    const part = Number(b.dataset.odl);
    const st = OFFLINE.status && OFFLINE.status.parts && OFFLINE.status.parts[part];
    if (st && st.complete) deletePart(part); else downloadPart(part);
  });
}

/* ---------- 按钮按下反馈（iOS 兼容） ---------- */
function bindPressFeedback() {
  document.addEventListener('touchstart', () => {}, { passive: true });
  const SEL = 'button, label.btn';
  document.addEventListener('pointerdown', e => { const b = e.target && e.target.closest && e.target.closest(SEL); if (b) b.classList.add('pressing'); }, true);
  const clear = () => document.querySelectorAll('.pressing').forEach(b => b.classList.remove('pressing'));
  ['pointerup', 'pointercancel', 'pointerleave', 'touchend', 'touchcancel'].forEach(ev => document.addEventListener(ev, clear, true));
  window.addEventListener('blur', clear);
}

/* ---------- 调试/验收接口（只读状态 + 触发页面已有功能） ---------- */
function exposeDebug() {
  window.__M1 = {
    version: APP_VERSION,
    snapshot: () => ({
      view: S.view, scopeId: S.practice.scopeId, idx: S.practice.idx, total: S.practice.items.length,
      currentId: S.practice.items[S.practice.idx] ? S.practice.items[S.practice.idx].id : null,
      cur: cur ? { listen: cur.listen, independent: cur.listenIndependent, hints: cur.hints.slice(), visibleHints: (cur.visibleHints || []).slice(), retest: cur.retest, speak: cur.speak, plays: cur.plays } : null,
      radio: { scope: R.scopeId, idx: R.idx, playing: R.playing, mode: R.mode, rate: R.rate, total: R.items.length, sessionActive: R.sessionActive },
      dict: { open: D.open, idx: D.idx, done: D.done, sel: D.sel, plays: D.plays, session: D.session ? { words: D.session.words, filled: D.session.filled, keys: D.session.keys } : null },
      offline: OFFLINE.status, busy: OFFLINE.busy,
      audio: { paused: audio.paused, currentTime: audio.currentTime, playbackRate: audio.playbackRate, preservesPitch: audio.preservesPitch, readyState: audio.readyState },
      radioAudio: { paused: radioAudio.paused, currentTime: radioAudio.currentTime, playbackRate: radioAudio.playbackRate, preservesPitch: radioAudio.preservesPitch },
      scopes: Object.fromEntries(Object.keys(S.scopes).map(k => [k, S.scopes[k].length])),
      courseVersion: S.stage ? S.stage.courseVersion : null,
    }),
    getRecords: allRecords,
    buildBackup,
    parseLegacy: (payload) => CoreLogic.previewLegacyMigration(payload, S.legacyMap),
    showLegacyPreview,
    openPractice, openCatalog, openRadio, loadRadioScope,
    downloadPart, downloadAll, deletePart, deleteAllOffline, refreshOfflineStatus,
    renderHome, radioRender,
  };
}

/* ---------- 启动 ---------- */
async function boot() {
  bindPressFeedback();
  $('#backBtn').addEventListener('click', goBack);
  bindPartsEvents();
  bindCatalogEvents();
  bindPracticeEvents();
  bindRecordEvents();
  bindDictEvents();
  bindRadioEvents();
  bindOfflineEvents();
  $('#enterA').addEventListener('click', () => openPractice('moduleA'));
  $('#enterB').addEventListener('click', () => openPractice('moduleB'));
  $('#enterSamples').addEventListener('click', () => openPractice('samples'));
  loadPracticeRate();
  try {
    const [stage, resources, samples] = await Promise.all([
      fetch('data/stage1.json').then(r => { if (!r.ok) throw new Error('stage1 http ' + r.status); return r.json(); }),
      fetch('data/resources.json').then(r => { if (!r.ok) throw new Error('resources http ' + r.status); return r.json(); }),
      fetch('data/samples.json').then(r => { if (!r.ok) throw new Error('samples http ' + r.status); return r.json(); }),
    ]);
    S.stage = stage; S.resources = resources; S.samples = samples;
    S.legacyMap = stage.legacyMap || {};
    S.scopes = CoreLogic.buildScopeLists(stage, samples);
    radioPopulateScopes();
    exposeDebug();
    setView('home');
    refreshOfflineStatus();
    document.documentElement.dataset.ready = '1';
  } catch (e) {
    document.body.innerHTML = '<p style="padding:24px">加载课程数据失败：' + escapeHtml(e.message || e) + '。请通过本地服务器打开应用目录，不要直接双击 HTML。</p>';
  }
}
boot();
})();
