(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const APP_VERSION = 'm1-2.0';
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
const LS_UI='m1_ui_prefs_v1', LS_FILTERS='m1_practice_filter_v1', LS_MORE='m1_more_expanded_v1', LS_OFFLINE='m1_offline_queue_v1', LS_LAST_SCOPE='m1_last_scope_v1';
const S = {
  stage: null, resources: null, samples: null, scopes: {}, legacyMap: {},
  view: 'home', backTarget: null, catalogPart: null, catalogFilter: 'all', catalogQuery: '',
  practice: { scopeId: null, items: [], idx: 0, isSpeed: false, diffFilter: 'all', direction: 'en2zh', more: false, hideText: false },
  ui: { size: 'normal', theme: 'light' },
};
const RECORDS_MAP = {};   // 按永久课程 ID 缓存记录（含难度）
let cur = null;
const MEM = {};
const audio = new Audio();
const recAudio = new Audio();
const previewAudio = new Audio();
let playToken = 0;
let lastAudioPath = '', lastRadioPath = '';
const audioLog = []; // 最近播放路径（调试/验收用）
let recorder = null, recStream = null, recChunks = [], recStart = 0;
function preservePitch(a) {
  try { a.preservesPitch = true; a.webkitPreservesPitch = true; a.mozPreservesPitch = true; } catch (e) {}
}
[audio, recAudio, previewAudio].forEach(preservePitch);

const DIFF_LABEL = { easy: '简单', normal: '一般', hard: '困难' };
const ICON_PLAY = '<svg class="ic-play" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 5.3v13.4L19 12z" fill="currentColor" stroke="none"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="7" y="5" width="3.6" height="14" rx="1.1" fill="currentColor" stroke="none"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.1" fill="currentColor" stroke="none"/></svg>';
const ICON_WAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>';
function setPlayButtonIcon(btn, playing) {
  if (!btn) return;
  if (btn.id === 'radioToggle') btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  else btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  btn.setAttribute('aria-label', playing ? '暂停' : '播放');
}
function syncTransport() {
  const playing = !audio.paused && !audio.ended;
  setPlayButtonIcon($('#playBtn'), playing);
  const orb = document.querySelector('.wave-orb');
  if (orb) {
    orb.classList.toggle('playing', playing);
    orb.setAttribute('aria-label', playing ? '暂停' : '播放');
  }
}
audio.addEventListener('play', syncTransport);
audio.addEventListener('pause', syncTransport);
audio.addEventListener('ended', () => { syncTransport(); if (cur) saveCur(); });

function freshState() {
  return { difficulty: null, hints: [], visibleHints: [], retest: null, plays: 0, recUrl: null };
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
function resourceFor(resId) { return (S.resources && S.resources.resources && S.resources.resources[resId]) || null; }
function resFile(resId) { const r = resourceFor(resId); return r ? r.file : ''; }
function itemAudioFile(it, lang) { return resFile(lang === 'zh' ? it.zhResId : it.audioResId); }
function itemDuration(it) { const r = resourceFor(it.audioResId); return r ? r.duration : 0; }
function getRecord(id) { return RECORDS_MAP[id] || MEM[id] || null; }
function difficultyOf(id) { const r = getRecord(id); return (r && (r.difficulty === 'easy' || r.difficulty === 'normal' || r.difficulty === 'hard')) ? r.difficulty : null; }

/* ---------- 音频 Blob 预热 ---------- */
const BLOBS = {}, BLOB_LOADING = {};
let blobQueue = [], blobBusy = 0;
const BLOB_CONCURRENCY = 4;
function loadBlob(path) {
  if (!path) return Promise.resolve(null);
  if (BLOBS[path]) return Promise.resolve(BLOBS[path]);
  if (BLOB_LOADING[path]) return BLOB_LOADING[path];
  BLOB_LOADING[path] = fetch(path).then(r => { if (!r.ok) throw new Error('http ' + r.status); return r.blob(); })
    .then(b => { const u = URL.createObjectURL(b); BLOBS[path] = u; delete BLOB_LOADING[path]; return u; })
    .catch(() => { delete BLOB_LOADING[path]; return null; });
  return BLOB_LOADING[path];
}
function pumpBlobs() {
  while (blobBusy < BLOB_CONCURRENCY && blobQueue.length) {
    const path = blobQueue.shift(); blobBusy++;
    loadBlob(path).finally(() => { blobBusy--; pumpBlobs(); });
  }
}
function enqueueBlob(path) { if (!path || BLOBS[path] || BLOB_LOADING[path] || blobQueue.indexOf(path) >= 0) return; blobQueue.push(path); pumpBlobs(); }
function audioSrcFor(path) { if (BLOBS[path]) return BLOBS[path]; enqueueBlob(path); return path; }
function warmItem(it) { if (!it) return; enqueueBlob(itemAudioFile(it, 'en')); enqueueBlob(itemAudioFile(it, 'zh')); }
function warmAround(items, idx) { [idx - 1, idx, idx + 1, idx + 2].forEach(k => { if (k >= 0 && k < items.length) warmItem(items[k]); }); }
function stopAudio() {
  playToken++;
  audio.onended = null;
  try { audio.pause(); audio.currentTime = 0; } catch (e) {}
  syncTransport();
}
function speedPromptLang() {
  return (S.practice.isSpeed && S.practice.direction === 'zh2en') ? 'zh' : 'en';
}
function playAudioPath(path, rate, onEnded) {
  if (!path) return null;
  stopAudio();
  lastAudioPath = path; audioLog.push(path); if (audioLog.length > 20) audioLog.shift();
  const token = ++playToken;
  audio.src = audioSrcFor(path);
  audio.playbackRate = rate || 1;
  audio.onended = () => { if (onEnded && token === playToken) onEnded(); };
  audio.play().catch(() => {});
  return token;
}
function playCurrentPrompt(rate) {
  if (!cur || !S.practice.items.length) return;
  const item = S.practice.items[S.practice.idx];
  cur.plays = (cur.plays || 0) + 1;
  const lang = speedPromptLang();
  return playAudioPath(itemAudioFile(item, lang), rate || 1);
}
function playEnglish(rate) {
  if (!cur || !S.practice.items.length) return;
  const item = S.practice.items[S.practice.idx];
  cur.plays = (cur.plays || 0) + 1;
  return playAudioPath(itemAudioFile(item, 'en'), rate || 1);
}
function playNormal(rate) { return playCurrentPrompt(rate); }
function playChunks() { playCurrentPrompt(currentPracticeRate()); }
function playOriginalThenMine() {
  if (!cur || !cur.recUrl) return;
  const item = S.practice.items[S.practice.idx];
  playAudioPath(itemAudioFile(item, 'en'), 1, () => { recAudio.src = cur.recUrl; recAudio.play().catch(() => {}); });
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

/* ---------- UI 外观 / 设置 ---------- */
function readUiPrefs() {
  const v = readJsonLS(LS_UI, {});
  return { size: ['normal','large','xlarge'].indexOf(v.size) >= 0 ? v.size : 'normal', theme: v.theme === 'dark' ? 'dark' : 'light' };
}
function saveUiPrefs() { writeJsonLS(LS_UI, S.ui); }
function applyUiToScreen() {
  const sc = $('#screen'); if (!sc) return;
  sc.className = `screen theme-${S.ui.theme} palette-BP size-${S.ui.size}`;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', S.ui.theme === 'dark' ? '#101a1e' : '#f7f6f2');
  $$('[data-uisize]').forEach(b => b.classList.toggle('on', b.dataset.uisize === S.ui.size));
  $$('[data-uitheme]').forEach(b => b.classList.toggle('on', b.dataset.uitheme === S.ui.theme));
}
function setUiSize(v) { if (['normal','large','xlarge'].indexOf(v) < 0) return; S.ui.size = v; saveUiPrefs(); applyUiToScreen(); fitSpeedWord(); }
function setUiTheme(v) { if (v !== 'light' && v !== 'dark') return; S.ui.theme = v; saveUiPrefs(); applyUiToScreen(); }

/* ---------- 练习范围 / 难度筛选 / 位置 ---------- */
function readPracticePos() { const v = readJsonLS(LS_POS, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function savePracticePos(scopeId, id) { const p = readPracticePos(); p[scopeId] = id; writeJsonLS(LS_POS, p); }
function readFilterMap() { const v = readJsonLS(LS_FILTERS, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function saveFilterFor(scopeId, filter) { const m = readFilterMap(); m[scopeId] = filter; writeJsonLS(LS_FILTERS, m); }
function readMorePref() { try { return localStorage.getItem(LS_MORE) === '1'; } catch (e) { return false; } }
function writeMorePref(v) { try { localStorage.setItem(LS_MORE, v ? '1' : '0'); } catch (e) {} }
function readSpeedDirection() { const v = readJsonLS('m1_speed_direction_v1', 'en2zh'); return v === 'zh2en' ? 'zh2en' : 'en2zh'; }
function saveSpeedDirection(v) { writeJsonLS('m1_speed_direction_v1', v === 'zh2en' ? 'zh2en' : 'en2zh'); }
function readLastScope() { const v = readJsonLS(LS_LAST_SCOPE, null); return (v && v.scopeId && S.scopes[v.scopeId]) ? v : null; }
function saveLastScope(scopeId, id) { writeJsonLS(LS_LAST_SCOPE, { scopeId, id, updatedAt: new Date().toISOString() }); }
function scopeIsSpeed(scopeId) { return scopeId === 'moduleA' || /-A$/.test(scopeId || ''); }
function diffMatches(item, diffFilter) {
  if (!diffFilter || diffFilter === 'all') return true;
  const d = difficultyOf(item.id);
  if (diffFilter === 'none') return !d;
  return d === diffFilter;
}
function getScopeItems(scopeId, diffFilter) {
  const base = S.scopes[scopeId] || [];
  if (!diffFilter || diffFilter === 'all') return base.slice();
  return base.filter(it => diffMatches(it, diffFilter));
}
function resumeTextFor(scopeId) {
  const items = S.scopes[scopeId] || [];
  const p = readPracticePos();
  const idx = items.findIndex(x => x.id === p[scopeId]);
  return idx >= 0 ? `上次：第 ${idx + 1} / ${items.length} 条` : '';
}
function getPracticeRate() {
  const el = $('#practiceRate');
  const v = el ? Number(el.value) : Number(localStorage.getItem(LS_RATE) || 1);
  return ([0.7, 0.8, 0.9, 1, 1.1, 1.2].indexOf(v) >= 0) ? v : 1;
}
function currentPracticeRate() { return getPracticeRate(); }
function setPracticeRateUI(v) {
  const el = $('#practiceRate'); if (el) el.value = String(v);
  try { localStorage.setItem(LS_RATE, String(v)); } catch (e) {}
}
function loadPracticeRate() {
  const v = Number(localStorage.getItem(LS_RATE) || 1);
  setPracticeRateUI(([0.7, 0.8, 0.9, 1, 1.1, 1.2].indexOf(v) >= 0) ? v : 1);
}

/* ---------- 视图切换 ---------- */
function practiceSubLabel(item) {
  const sc = S.practice.scopeId;
  const base = CoreLogic.scopeLabel(sc, S.stage ? S.stage.parts : []);
  if (sc === 'moduleA' || sc === 'moduleB') return item ? `第${item.part}部分 · ${moduleLabel(item)}` : base;
  return base;
}
function setView(view) {
  S.view = view;
  $('#viewHome').hidden = view !== 'home';
  $('#viewParts').hidden = view !== 'parts';
  $('#viewCatalog').hidden = view !== 'catalog';
  $('#viewPractice').hidden = view !== 'practice';
  $('#backBtn').hidden = view === 'home';
  const sb = $('#settingsBtn'); if (sb) sb.hidden = view !== 'practice';
  const sc = $('#screen'); if (sc) sc.dataset.page = view;
  if (view === 'home') {
    $('#appTitle').textContent = '英语学习';
    $('#appSub').textContent = '第一阶段 · 仅美音 Emma';
    S.backTarget = null;
    renderHome();
    refreshOfflineStatus().catch(() => {});
  } else if (view === 'parts') {
    $('#appTitle').textContent = '全部课程';
    $('#appSub').textContent = '第一阶段 · 10 个部分';
    renderPartsList();
    refreshOfflineStatus().catch(() => {});
  } else if (view === 'catalog') {
    $('#appTitle').textContent = '课程目录';
    $('#appSub').textContent = S.catalogPart ? `第一阶段 · 第${S.catalogPart}部分` : '第一阶段';
  } else if (view === 'practice') {
    const item = S.practice.items[S.practice.idx];
    $('#appTitle').textContent = S.practice.isSpeed ? '英语速练' : '英语精练';
    $('#appSub').textContent = S.practice.scopeId ? practiceSubLabel(item) : '';
  }
}
function goBack() {
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  closeAllPanels();
  if (S.view === 'practice' && S.backTarget && S.backTarget.view === 'catalog' && S.backTarget.part) {
    const part = S.backTarget.part; S.backTarget = null; openCatalog(part); return;
  }
  if (S.view === 'catalog') { openParts(); return; }
  S.backTarget = null; setView('home');
}
function openParts() { stopAudio(); setView('parts'); }
function openPractice(scopeId, startId, opts) {
  opts = opts || {};
  if (recorder && recorder.state === 'recording') stopRec();
  stopPreview(); stopAudio();
  const baseScope = scopeId;
  if (!S.scopes[baseScope]) { toast('这个范围暂无课程'); return; }
  const savedFilters = readFilterMap();
  let filter = opts.diffFilter || savedFilters[baseScope] || 'all';
  let items = getScopeItems(baseScope, filter);
  if (!items.length) { filter = 'all'; items = getScopeItems(baseScope, 'all'); }
  if (!items.length) { toast('这个范围暂无课程'); return; }
  const isSpeed = scopeIsSpeed(baseScope);
  S.practice.scopeId = baseScope;
  S.practice.isSpeed = isSpeed;
  S.practice.direction = readSpeedDirection();
  S.practice.diffFilter = filter;
  S.practice.more = readMorePref();
  S.practice.hideText = false;
  S.practice.items = items;
  const pos = readPracticePos();
  let idx = startId ? items.findIndex(x => x.id === startId) : -1;
  if (idx < 0) idx = items.findIndex(x => x.id === pos[baseScope]);
  if (idx < 0) idx = 0;
  S.practice.idx = idx;
  setView('practice');
  renderItem();
}
function applyPracticeFilter(newFilter) {
  const scopeId = S.practice.scopeId; if (!scopeId) return false;
  if (['all','none','easy','normal','hard'].indexOf(newFilter) < 0) return false;
  const items = getScopeItems(scopeId, newFilter);
  if (!items.length) { toast('该难度暂无课程'); return false; }
  const pos = readPracticePos();
  S.practice.diffFilter = newFilter;
  S.practice.items = items;
  let idx = items.findIndex(x => x.id === pos[scopeId]);
  if (idx < 0) idx = 0;
  S.practice.idx = idx;
  saveFilterFor(scopeId, newFilter);
  renderItem();
  return true;
}

/* ---------- 首页 / 部分目录 ---------- */
function renderHome() {
  if (!S.stage) return;
  const st = S.stage.stats;
  const ca = $('#countA'), cb = $('#countB'), hc = $('#homeStageCount');
  if (ca) ca.textContent = st.aOnly;
  if (cb) cb.textContent = st.bOnly;
  if (hc) hc.textContent = `共 ${st.total.toLocaleString()} 条`;
  const ra = $('#resumeA'); if (ra) ra.textContent = resumeTextFor('moduleA');
  const rb = $('#resumeB'); if (rb) rb.textContent = resumeTextFor('moduleB');
  const hm = $('#homeCourseMeta');
  if (hm) hm.innerHTML = `速练 ${st.aOnly} 条 · 精练 ${st.bOnly} 条<br>课程版本 ${escapeHtml(S.stage.courseVersion)}（索引 v${escapeHtml(S.stage.indexVersion)}）`;
  const last = readLastScope();
  const scopeId = (last && last.scopeId) ? last.scopeId : 'moduleB';
  const list = S.scopes[scopeId] || [];
  const pos = readPracticePos();
  const targetId = (last && last.id) || pos[scopeId];
  let idx = list.findIndex(x => x.id === targetId);
  const ctitle = $('#continueTitle'), csub = $('#continueSub'), cprog = $('#continueProgress');
  if (ctitle) ctitle.textContent = scopeIsSpeed(scopeId) ? '英语速练' : (scopeId === 'samples' ? '阶段 2/3 验收样本' : '英语精练');
  if (csub) csub.textContent = idx >= 0 ? `${CoreLogic.scopeLabel(scopeId, S.stage.parts)} · 上次第 ${idx + 1} / ${list.length} 条` : `${CoreLogic.scopeLabel(scopeId, S.stage.parts)} · 尚未开始`;
  if (cprog) cprog.style.width = idx >= 0 && list.length ? `${((idx + 1) / list.length * 100).toFixed(1)}%` : '0%';
  updateOfflineHomeUI();
}
function partOfflineInfo(part) {
  const s = OFFLINE.status;
  if (!s || !s.supported) return { text: '离线不可用', cls: 'warn', complete: false };
  const p = s.parts && s.parts[part];
  if (!p) return { text: '离线未知', cls: '', complete: false };
  const job = offlineJobForPart(part);
  if (job) return { text: job.state === 'running' ? `下载中 ${job.progress || ''}` : '排队中', cls: 'warn', complete: false };
  if (p.complete) return { text: '已下载', cls: 'ok', complete: true };
  return { text: p.have ? `部分 ${p.have}/${p.total}` : '未下载', cls: '', complete: false };
}
function renderPartsList() {
  const el = $('#partsList'); if (!el || !S.stage) return;
  const pc = $('#partsCount'); if (pc) pc.textContent = `共 ${S.stage.stats.total} 条`;
  const note = $('#partsOfflineNote'); if (note) note.textContent = offlineHomeSummaryText();
  el.innerHTML = S.stage.parts.map(p => {
    const off = partOfflineInfo(p.part);
    const job = offlineJobForPart(p.part);
    return `<div class="part-card" data-part="${p.part}">
      <div class="part-head">
        <button class="part-title" data-act="catalog" data-part="${p.part}">第${p.part}部分 · ${escapeHtml(p.title)}</button>
        <span class="part-badge ${off.cls}" data-part-badge="${p.part}">${escapeHtml(off.text)}</span>
      </div>
      <div class="part-counts">共 ${p.total} 条 · 速练 ${p.aOnly} 条 · 精练 ${p.bOnly} 条</div>
      <div class="part-actions">
        <button class="btn" data-act="practice-A" data-part="${p.part}"${p.aOnly ? '' : ' disabled'}>⚡ 速练 (${p.aOnly})</button>
        <button class="btn" data-act="practice-B" data-part="${p.part}"${p.bOnly ? '' : ' disabled'}>🎧 精练 (${p.bOnly})</button>
        <button class="btn" data-act="radio" data-part="${p.part}">🎧 随身听</button>
        <button class="btn" data-act="${job ? 'queued' : (off.complete ? 'del-part' : 'dl-part')}" data-part="${p.part}"${job ? ' disabled' : ''}>${job ? '排队/下载中' : (off.complete ? '删除离线' : (off.have ? '补全离线' : '下载离线'))}</button>
      </div>
    </div>`;
  }).join('');
}
function bindPartsEvents() {
  $('#partsList').addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, part = Number(b.dataset.part);
    if (act === 'catalog') openCatalog(part);
    else if (act === 'practice-A') { S.backTarget = null; openPractice('part-' + part + '-A'); }
    else if (act === 'practice-B') { S.backTarget = null; openPractice('part-' + part + '-B'); }
    else if (act === 'radio') openRadio('part-' + part);
    else if (act === 'dl-part') enqueuePart(part);
    else if (act === 'del-part') await deletePart(part);
  });
  const dq = $('#downloadStageQuickBtn');
  if (dq) dq.addEventListener('click', () => enqueueAll());
}

/* ---------- 课程目录 ---------- */
function openCatalog(part) {
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  S.catalogPart = part; S.catalogFilter = 'all'; S.catalogQuery = '';
  const si = $('#catalogSearch'); if (si) si.value = '';
  setView('catalog');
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
  $('#catalogList').innerHTML = list.map(it => {
    const d = difficultyOf(it.id);
    return `<div class="cat-item">
      <div class="en">${escapeHtml(it.text)}</div>
      <div class="zh">${escapeHtml(it.zh)}</div>
      <div class="cat-meta">
        <span class="tag ${it.module === 'B' ? 'b' : ''}">${escapeHtml(moduleLabel(it))}</span>
        ${d ? `<span class="tag ${d}">${DIFF_LABEL[d]}</span>` : ''}
        <span>${it.id}</span><span>${escapeHtml(RAW_TYPE[it.rawType] || it.rawType)}</span><span>${it.wc} 词</span><span>${itemDuration(it).toFixed(2)}s</span>
      </div>
      <div class="cat-btns">
        <button class="btn" data-act="play" data-res="${escapeHtml(it.audioResId)}">▶ 听美音</button>
        <button class="btn" data-act="train" data-id="${escapeHtml(it.id)}">练这句</button>
      </div>
    </div>`;
  }).join('') || '<div class="note">没有匹配的课程。</div>';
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
  $('#catalogBackParts').addEventListener('click', openParts);
  $('#catalogList').addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b || !S.catalogPart) return;
    const act = b.dataset.act;
    if (act === 'play') {
      const resId = b.dataset.res, file = resFile(resId); if (!file) return;
      if (previewRes === resId && !previewAudio.paused) { stopPreview(); return; }
      stopPreview(); previewAudio.src = audioSrcFor(file); previewAudio.playbackRate = 1; previewRes = resId;
      b.textContent = '⏸ 停止'; b.classList.add('primary'); previewAudio.onended = () => stopPreview(); previewAudio.play().catch(() => stopPreview());
    } else if (act === 'train') {
      const id = b.dataset.id; S.backTarget = { view: 'catalog', part: S.catalogPart };
      openPractice('part-' + S.catalogPart, id);
    }
  });
}

/* ---------- 句子训练：提示 / 难度 / 内容渲染 ---------- */
const HINT_LABEL = { slow: '慢速', chunk: '分段', en: '英文', zh: '中文', ipa: '音标', scene: '场景', kw: '关键词' };
const HINT_ID = { slow: 'slowBtn', chunk: 'chunkBtn', en: 'enBtn', zh: 'zhBtn', ipa: 'ipaBtn', scene: 'sceneBtn', kw: 'kwBtn' };
function hintAvailable(name, item) {
  if (!item) return false;
  if (name === 'slow' || name === 'en' || name === 'zh') return true;
  if (name === 'ipa') return !!(item.ipa && item.ipa.us);
  if (name === 'scene') return !!item.sceneHint;
  if (name === 'kw') return Array.isArray(item.keywords) && item.keywords.length > 0;
  if (name === 'chunk') return Array.isArray(item.chunks) && item.chunks.length > 0;
  return false;
}
function hintDefs(item) {
  const common = ['slow'];
  if (hintAvailable('chunk', item)) common.push('chunk');
  common.push('en', 'zh');
  const extra = ['ipa', 'scene', 'kw'].filter(k => hintAvailable(k, item));
  return { common, extra };
}
function initialVisibleHints(item) {
  if (!S.practice.isSpeed) return [];
  if (S.practice.direction === 'zh2en') return hintAvailable('zh', item) ? ['zh'] : [];
  const v = ['en'];
  if (hintAvailable('ipa', item)) v.push('ipa');
  return v;
}
function hintButtonHTML(key, active, forceOff) {
  const id = HINT_ID[key] || '';
  const on = active && !forceOff;
  return `<button class="hint-btn${on ? ' active' : ''}" id="${id}" data-hint="${key}">${HINT_LABEL[key]}</button>`;
}
function renderPracticeHints(item) {
  const el = $('#practiceHints'); if (!el) return;
  const defs = hintDefs(item);
  const vh = cur ? (cur.visibleHints || []) : [];
  const blind = !S.practice.isSpeed && (S.practice.hideText || !vh.some(h => h !== 'slow'));
  const extraActive = defs.extra.some(k => vh.includes(k));
  const hasMore = defs.extra.length > 0;
  const moreOpen = hasMore && S.practice.more;
  let html = `<div class="hints">${defs.common.map(k => hintButtonHTML(k, vh.includes(k), blind && k !== 'slow')).join('')}`;
  if (hasMore) html += `<button class="hint-btn more${moreOpen ? ' active' : ''}${(!moreOpen && extraActive) ? ' has-active' : ''}" id="moreBtn" data-action="more" aria-expanded="${moreOpen}">${moreOpen ? '收起' : '更多'}${moreOpen ? '⌃' : '›'}${(!moreOpen && extraActive) ? '<span class="more-dot"></span>' : ''}</button>`;
  html += `</div>`;
  if (moreOpen) html += `<div class="more-row">${defs.extra.map(k => hintButtonHTML(k, vh.includes(k), false)).join('')}</div>`;
  el.innerHTML = html;
}
function renderPracticeDifficulty(item) {
  const el = $('#practiceDifficulty'); if (!el) return;
  const d = cur ? cur.difficulty : null;
  const items = [['easy','简单'],['normal','一般'],['hard','困难']];
  el.innerHTML = items.map(([k,label]) => `<button class="diff-btn ${k}${d === k ? ' active' : ''}" data-diff="${k}" title="再次点击恢复未分级"><i></i><span>${label}</span>${d === k ? '<svg class="diff-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.3 4.3L19 6.8"/></svg>' : ''}</button>`).join('');
}
function renderIpaTokens(ipa) {
  return String(ipa || '').split(/\s+/).filter(Boolean).map(tok => `<span class="ipa-tok">${escapeHtml(tok)}</span>`).join(' ');
}
function renderPracticeContent() {
  const wrap = $('#practiceContent'); if (!wrap || !cur) return;
  const item = S.practice.items[S.practice.idx]; if (!item) return;
  const vh = cur.visibleHints || [];
  if (S.practice.isSpeed) {
    const en2zh = S.practice.direction !== 'zh2en';
    const showEn = vh.includes('en'), showZh = vh.includes('zh'), showIpa = vh.includes('ipa') && showEn && hintAvailable('ipa', item);
    let main;
    if (en2zh) main = showEn ? `<div class="speed-word">${escapeHtml(item.text)}</div>` : `<div class="speed-word" data-prompt="1" style="font-size:32px;color:var(--muted);font-weight:500">听发音，想英文</div>`;
    else main = showEn ? `<div class="speed-word">${escapeHtml(item.text)}</div>` : `<div class="speed-word" data-prompt="1" style="font-size:40px">${escapeHtml(item.zh)}</div>`;
    const ipaHtml = showIpa ? `<div class="speed-ipa">${renderIpaTokens(item.ipa.us)}</div>` : '';
    const zhSlot = (en2zh && showZh) ? `<div class="speed-zh-slot"><div class="speed-zh">${escapeHtml(item.zh)}</div></div>` : `<div class="speed-zh-slot"></div>`;
    wrap.innerHTML = `<div class="speed-body">${main}${ipaHtml}${zhSlot}</div>`;
    fitSpeedWord();
    return;
  }
  const blind = S.practice.hideText || !vh.some(h => h !== 'slow');
  if (blind) {
    wrap.innerHTML = `<div class="intensive-body"><div class="intensive-inner"><div class="blind-center">
      <button class="wave-orb" id="waveOrb" aria-label="播放 / 暂停">${ICON_WAVE}</button>
      <div class="blind-title">聆听英语</div>
      <div class="blind-sub">先不看文字，点击播放开始盲听</div>
    </div></div></div>`;
    syncTransport();
    return;
  }
  const long = (item.wc || 0) >= 9 || item.text.length > 60;
  const showEn = vh.includes('en'), showZh = vh.includes('zh');
  const textBlock = `<div class="text-block${long ? ' long' : ''}">
    ${showEn ? `<div class="sentence-en${long ? ' long' : ''}">${escapeHtml(item.text)}</div>` : ''}
    ${showZh ? `<div class="sentence-zh">${escapeHtml(item.zh || '')}</div>` : ''}
  </div>`;
  let hintHtml = '';
  const rows = [];
  if (vh.includes('ipa') && hintAvailable('ipa', item)) rows.push(`<div class="hint-row"><div class="hint-label">音标</div><div class="hint-text ipa-text">${renderIpaTokens(item.ipa.us)}${item.ipa.note ? `<div class="hint-note">${escapeHtml(item.ipa.note)}</div>` : ''}</div></div>`);
  if (vh.includes('chunk') && hintAvailable('chunk', item)) rows.push(`<div class="hint-row" style="flex-direction:column;gap:5px"><div class="hint-label">分段</div><div class="chunks">${item.chunks.map((x, i) => `<span class="chunk-chip${i === 0 ? ' playing' : ''}">${escapeHtml(x)}</span>`).join('')}</div></div>`);
  if (vh.includes('scene') && hintAvailable('scene', item)) rows.push(`<div class="hint-row"><div class="hint-label">场景</div><div class="hint-text">${escapeHtml(item.sceneHint)}</div></div>`);
  if (vh.includes('kw') && hintAvailable('kw', item)) rows.push(`<div class="hint-row"><div class="hint-label">关键词</div><div class="hint-text">${escapeHtml(item.keywords.join(' · '))}</div></div>`);
  if (rows.length) hintHtml = `<div id="hintBox" class="hint-box">${rows.join('')}</div>`;
  wrap.innerHTML = `<div class="intensive-body"><div class="intensive-inner${long ? ' long-inner' : ''}">${textBlock}${hintHtml}</div></div>`;
  syncTransport();
}
function fitSpeedWord() {
  if (!S.practice.isSpeed) return;
  const el = document.querySelector('.speed-word'); if (!el) return;
  const text = (el.textContent || '').trim();
  if (!/^[A-Za-z][A-Za-z\s'’\-]*$/.test(text) || el.dataset.prompt === '1') return;
  const body = el.closest('.speed-body'); if (!body) return;
  const w = window.innerWidth;
  let base = w >= 1280 ? 80 : w >= 900 ? 76 : w >= 600 ? 66 : 58;
  if (S.ui.size === 'large') base += 6;
  if (S.ui.size === 'xlarge') base += 12;
  const len = text.replace(/\s+/g, '').length;
  const factor = len <= 6 ? 1 : len <= 9 ? 0.92 : len <= 12 ? 0.82 : 0.72;
  let fs = Math.round(base * factor);
  el.style.fontSize = fs + 'px';
  const cs = getComputedStyle(body);
  const avail = Math.max(120, body.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0) - 4);
  let guard = 0;
  while (el.scrollWidth > avail && fs > 24 && guard < 40) { fs -= 2; el.style.fontSize = fs + 'px'; guard++; }
}
function updateAudioState(item) {
  const el = $('#audioState'); if (!el) return;
  const dur = itemDuration(item);
  const txt = `美音 Emma · ${dur ? dur.toFixed(2) + 's' : ''}`;
  el.textContent = txt; el.className = 'note';
  if ('caches' in window) {
    caches.open(AUDIO_CACHE).then(c => c.match(new URL(itemAudioFile(item, 'en'), location.href).href)).then(hit => {
      if (hit) { el.textContent = txt + ' · 已离线'; el.className = 'note ok'; }
    }).catch(() => {});
  }
}
function renderItem(opts) {
  opts = opts || {};
  const item = S.practice.items[S.practice.idx]; if (!item) return;
  if (recorder && recorder.state === 'recording') stopRec();
  cur = freshState();
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  const rec = getRecord(item.id);
  cur.difficulty = (rec && ['easy','normal','hard'].indexOf(rec.difficulty) >= 0) ? rec.difficulty : null;
  cur.retest = rec ? (rec.retest || null) : null;
  cur.hints = []; cur.visibleHints = initialVisibleHints(item);
  cur.hints = cur.visibleHints.slice();
  S.practice.hideText = false;
  savePracticePos(S.practice.scopeId, item.id);
  saveLastScope(S.practice.scopeId, item.id);
  const total = S.practice.items.length, idx = S.practice.idx;
  $('#idxText').textContent = `${idx + 1} / ${total}`;
  const sl = $('#practiceScopeLabel');
  if (sl) sl.textContent = CoreLogic.scopeLabel(S.practice.scopeId, S.stage.parts) + (S.practice.diffFilter !== 'all' ? ` · ${S.practice.diffFilter === 'none' ? '未分级' : DIFF_LABEL[S.practice.diffFilter]}` : '') + (S.practice.isSpeed ? ` · ${S.practice.direction === 'zh2en' ? '听中想英' : '听英想中'}` : '');
  const pf = $('#practiceProgress'); if (pf) pf.style.width = `${total ? ((idx + 1) / total * 100).toFixed(1) : 0}%`;
  const view = $('#viewPractice'); if (view) { view.classList.toggle('speed-mode', S.practice.isSpeed); view.classList.toggle('intensive-mode', !S.practice.isSpeed); }
  $('#prevBtn').disabled = idx === 0; $('#nextBtn').disabled = idx === total - 1;
  const train = $('#practiceTrainRow'), div = $('#practiceTrainDivider');
  if (train) train.hidden = S.practice.isSpeed;
  if (div) div.hidden = S.practice.isSpeed;
  renderPracticeHints(item);
  renderPracticeDifficulty(item);
  renderPracticeContent();
  updateAudioState(item);
  warmAround(S.practice.items, S.practice.idx);
  syncRetestNote();
  $('#appTitle').textContent = S.practice.isSpeed ? '英语速练' : '英语精练';
  $('#appSub').textContent = practiceSubLabel(item);
  renderSettingsUI();
}
function syncRetestNote() {
  const rn = $('#retestNote'); if (!rn) return;
  if (!cur || !cur.retest) { rn.textContent = ''; rn.className = 'note'; }
  else { rn.textContent = cur.retest === 'pass' ? '无字幕复测：能听懂 ✓' : '无字幕复测：还不能 ✗'; rn.className = 'note ' + (cur.retest === 'pass' ? 'ok' : 'bad'); }
  $$('[data-retest]').forEach(b => b.classList.toggle('on', !!(cur && cur.retest === b.dataset.retest)));
}
let saveTimer = null;
function saveCur(immediate) {
  if (!cur || !S.practice.items.length) return;
  const item = S.practice.items[S.practice.idx];
  const prev = RECORDS_MAP[item.id] || MEM[item.id] || {};
  const rec = Object.assign({}, prev, {
    id: item.id, text: item.text, zh: item.zh, stageId: item.stageId, part: item.part,
    module: item.module || null, category: moduleLabel(item),
    hints: cur.hints.slice(), visibleHints: (cur.visibleHints || []).slice(),
    retest: cur.retest || prev.retest || null,
    difficulty: cur.difficulty || null,
    plays: cur.plays || 0, updatedAt: new Date().toISOString(),
  });
  MEM[item.id] = rec; RECORDS_MAP[item.id] = rec;
  if (immediate) { storePut(rec); return; }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => storePut(rec), 250);
}
async function setItemDifficulty(item, diff) {
  if (!item) return;
  const prev = RECORDS_MAP[item.id] || MEM[item.id] || {};
  const rec = Object.assign({}, prev, { id: item.id, text: item.text, zh: item.zh, difficulty: diff || null, updatedAt: new Date().toISOString() });
  RECORDS_MAP[item.id] = rec; MEM[item.id] = rec;
  await storePut(rec);
}
async function allRecords() {
  const all = (await storeAll()).slice();
  Object.values(MEM).forEach(r => { const i = all.findIndex(x => x.id === r.id); if (i >= 0) all[i] = r; else all.push(r); });
  return all;
}
function toggleHint(name) {
  if (!cur) return false;
  const item = S.practice.items[S.practice.idx];
  if (!hintAvailable(name, item)) return false;
  if (!cur.visibleHints) cur.visibleHints = [];
  const vis = cur.visibleHints.indexOf(name);
  let nowOn = false;
  if (vis >= 0) cur.visibleHints.splice(vis, 1);
  else { cur.visibleHints.push(name); nowOn = true; if (!cur.hints.includes(name)) cur.hints.push(name); }
  if (name === 'slow' && nowOn) playCurrentPrompt(0.8);
  else if (S.practice.isSpeed && S.practice.direction === 'zh2en' && name === 'en' && nowOn) playEnglish(currentPracticeRate());
  renderPracticeHints(item);
  renderPracticeContent();
  saveCur();
  return nowOn;
}
function setLiveDifficulty(diff) {
  if (!cur) return;
  cur.difficulty = cur.difficulty === diff ? null : diff;
  renderPracticeDifficulty(S.practice.items[S.practice.idx]);
  saveCur(true);
}
function go(d, autoplay) {
  const n = S.practice.items.length;
  const ni = Math.min(n - 1, Math.max(0, S.practice.idx + d));
  if (ni === S.practice.idx) return;
  if (recorder && recorder.state === 'recording') stopRec();
  saveCur(true);
  S.practice.idx = ni;
  renderItem();
  if (autoplay) playCurrentPrompt(currentPracticeRate());
}

/* ---------- 学习工具（复测/跟读录音） ---------- */
function openTools(mode) {
  if (!cur) return;
  $('#toolsPanel').hidden = false;
  if (mode === 'retest') startRetest();
}
function closeTools() {
  if (recorder && recorder.state === 'recording') stopRec();
  try { recAudio.pause(); } catch (e) {}
  stopAudio();
  $('#toolsPanel').hidden = true;
  S.practice.hideText = false;
  renderPracticeContent();
}
function startRetest() {
  if (!cur) return;
  stopAudio();
  S.practice.hideText = true;
  $('#retestRow').hidden = false;
  renderPracticeContent();
  playEnglish(1);
}
function bindPracticeEvents() {
  $('#playBtn').addEventListener('click', () => {
    if (!cur) return;
    if (!audio.paused && !audio.ended) { audio.pause(); syncTransport(); return; }
    playCurrentPrompt(currentPracticeRate());
  });
  $('#prevBtn').addEventListener('click', () => go(-1, true));
  $('#nextBtn').addEventListener('click', () => go(1, true));
  $('#practiceHints').addEventListener('click', e => {
    const b = e.target.closest('[data-action="more"], [data-hint]'); if (!b) return;
    if (b.dataset.action === 'more') { S.practice.more = !S.practice.more; writeMorePref(S.practice.more); renderPracticeHints(S.practice.items[S.practice.idx]); return; }
    toggleHint(b.dataset.hint);
  });
  $('#practiceDifficulty').addEventListener('click', e => { const b = e.target.closest('[data-diff]'); if (b) setLiveDifficulty(b.dataset.diff); });
  $('#practiceContent').addEventListener('click', e => {
    const orb = e.target.closest('.wave-orb'); if (!orb) return;
    if (!audio.paused && !audio.ended) { audio.pause(); syncTransport(); } else playCurrentPrompt(currentPracticeRate());
  });
  $('#dictBtn').addEventListener('click', () => dictOpen());
  $('#openRecBtn').addEventListener('click', () => openTools('record'));
  $('#openRetestBtn').addEventListener('click', () => openTools('retest'));
  $('#closeTools').addEventListener('click', closeTools);
  $('#toolsPanel').addEventListener('click', e => { if (e.target.id === 'toolsPanel') closeTools(); });
  $('#retestBtn').addEventListener('click', startRetest);
  $$('[data-retest]').forEach(b => b.addEventListener('click', () => {
    if (!cur) return;
    cur.retest = b.dataset.retest;
    S.practice.hideText = false;
    $('#retestRow').hidden = true;
    syncRetestNote(); renderPracticeContent(); saveCur(true);
  }));
  $('#recBtn').addEventListener('click', () => { if (recorder && recorder.state === 'recording') stopRec(); else startRec(); });
  $('#playMineBtn').addEventListener('click', () => { if (!cur || !cur.recUrl) return; stopAudio(); recAudio.src = cur.recUrl; recAudio.play().catch(() => {}); });
  $('#playOrigBtn').addEventListener('click', () => playEnglish(1));
  $('#compareBtn').addEventListener('click', () => playOriginalThenMine());
  $('#practiceRate').addEventListener('change', e => {
    const v = Number(e.target.value); if ([0.7,0.8,0.9,1,1.1,1.2].indexOf(v) >= 0) setPracticeRateUI(v);
  });
  $('#settingsBtn').addEventListener('click', () => { if (S.view === 'practice') openPracticeSettings(); });
  $('#closePracticeSettings').addEventListener('click', () => { $('#practiceSettingsPanel').hidden = true; });
  $('#practiceSettingsPanel').addEventListener('click', e => { if (e.target.id === 'practiceSettingsPanel') $('#practiceSettingsPanel').hidden = true; });
  $('#practiceFilterRow').addEventListener('click', e => {
    const b = e.target.closest('[data-pfilter]'); if (!b) return;
    if (applyPracticeFilter(b.dataset.pfilter)) toast('已应用难度范围：' + (b.dataset.pfilter === 'all' ? '全部' : b.dataset.pfilter === 'none' ? '未分级' : DIFF_LABEL[b.dataset.pfilter]) + '（重新构建当前队列）');
  });
  $('#speedDirRow').addEventListener('click', e => {
    const b = e.target.closest('[data-speeddir]'); if (!b) return;
    S.practice.direction = b.dataset.speeddir === 'zh2en' ? 'zh2en' : 'en2zh'; saveSpeedDirection(S.practice.direction);
    if (S.practice.isSpeed) { cur.visibleHints = initialVisibleHints(S.practice.items[S.practice.idx]); cur.hints = cur.visibleHints.slice(); renderItem(); }
    toast(S.practice.direction === 'zh2en' ? '听中想英：切句先播中文，需要时点「英文」核对' : '听英想中：切句播英文，点「中文」核对');
  });
  document.addEventListener('click', e => {
    const sz = e.target.closest('[data-uisize]'); if (sz) { setUiSize(sz.dataset.uisize); return; }
    const th = e.target.closest('[data-uitheme]'); if (th) { setUiTheme(th.dataset.uitheme); return; }
  });
  window.addEventListener('resize', () => { fitSpeedWord(); });
}
function openPracticeSettings() { renderSettingsUI(); $('#practiceSettingsPanel').hidden = false; }
function renderSettingsUI() {
  const p = S.practice;
  $$('#practiceFilterRow [data-pfilter]').forEach(b => b.classList.toggle('on', b.dataset.pfilter === p.diffFilter));
  $$('#speedDirRow [data-speeddir]').forEach(b => b.classList.toggle('on', b.dataset.speeddir === p.direction));
  $$('[data-uisize]').forEach(b => b.classList.toggle('on', b.dataset.uisize === S.ui.size));
  $$('[data-uitheme]').forEach(b => b.classList.toggle('on', b.dataset.uitheme === S.ui.theme));
  const sw = $('#speedDirWrap'); if (sw) sw.hidden = !p.isSpeed;
  const note = $('#practiceSettingsNote');
  if (note) note.textContent = `当前范围：${CoreLogic.scopeLabel(p.scopeId, S.stage.parts)} · 难度筛选：${p.diffFilter === 'all' ? '全部' : p.diffFilter === 'none' ? '未分级' : DIFF_LABEL[p.diffFilter]}。难度标记立即保存，不会打断当前播放或当前队列。`;
  const rateSel = $('#practiceRate'); if (rateSel) rateSel.value = String(getPracticeRate());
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
    const hm = { slow: '慢速', ipa: '音标', chunk: '分段', scene: '场景', kw: '关键词', en: '英文', zh: '中文' };
    const lm = { none: '没听懂', partial: '部分听懂', full: '完全听懂' };
    const sm = { cant: '说不出', unsure: '不太顺', indep: '独立说出' };
    list.innerHTML = all.map(r => {
      const hints = (r.hints || []).map(x => hm[x] || x).join(',') || '未用提示';
      const rt = r.retest ? (r.retest === 'pass' ? '复测✓' : '复测✗') : '未复测';
      const df = r.difficulty ? DIFF_LABEL[r.difficulty] : '未分级';
      const oldBits = [];
      if (r.listen) oldBits.push('旧听力：' + (lm[r.listen] || r.listen));
      if (r.speak) oldBits.push('旧口语：' + (sm[r.speak] || r.speak));
      return `<div class="rec-item"><div class="t">${escapeHtml(r.id)} · ${escapeHtml((r.text || '').slice(0, 42))}</div>` +
        `<div class="m">难度：${df} · ${rt} · 提示：${escapeHtml(hints)}${oldBits.length ? ' · 历史数据保留（' + escapeHtml(oldBits.join(' / ')) + '）' : ''}</div></div>`;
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
        await storePut(norm); MEM[norm.id] = norm; RECORDS_MAP[norm.id] = norm;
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

/* ---------- 随身听（仅美音，四模式；难度筛选；设置面板；沉浸模式） ---------- */
const radioAudio = new Audio();
preservePitch(radioAudio);
const R = {
  playing: false, scopeId: 'stage1', diffFilter: 'all', items: [], idx: 0, mode: 'en_pause_en', pause: 0, rate: 1,
  enTimes: 2, enPauseTimes: 1, loop: true, unit: 'seq', groupRounds: 1, afterGroup: 'next',
  groupStart: 0, round: 1, sessionActive: false, token: 0, timer: null, resolveWait: null, resolvePlay: null, wake: null,
  showEn: true, showZh: true, immersive: false,
};
const RADIO_MODE_NAMES = { pure_en: '纯英文', en_pause_en: '英停英', en_zh_en: '英中英', zh_pause_en: '中停英' };
const RADIO_RATES = [0.7, 0.8, 0.9, 1, 1.1, 1.2];
const DIFF_FILTER_LABEL = { all: '全部', none: '未分级', easy: '简单', normal: '一般', hard: '困难' };
function readRadioStates() { const v = readJsonLS(LS_RADIO_STATES, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function writeRadioStates(m) { writeJsonLS(LS_RADIO_STATES, m); }
function radioStateKey() { return `${R.scopeId}|${R.diffFilter}`; }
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
    const label = id === 'stage1' ? `整个第一阶段 (${n})` : id === 'moduleA' ? `英语速练 A (${n})` : id === 'moduleB' ? `英语精练 B (${n})` : CoreLogic.scopeLabel(id, S.stage.parts) + ` (${n})`;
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
  setPlayButtonIcon($('#radioToggle'), false);
}
function radioPlaySrc(src) {
  return new Promise(res => {
    if (!R.playing || !src) return res();
    R.resolvePlay = res;
    lastRadioPath = src;
    const real = audioSrcFor(src);
    if (radioAudio.dataset.src === real) {
      try { radioAudio.currentTime = 0; } catch (e) {}
      try { radioAudio.load(); } catch (e) {}
    } else { radioAudio.dataset.src = real; radioAudio.src = real; }
    radioAudio.playbackRate = R.rate;
    radioAudio.onended = () => { R.resolvePlay = null; res(); };
    radioAudio.onerror = () => { R.resolvePlay = null; res(); };
    const p = radioAudio.play();
    if (p && p.catch) p.catch(() => { R.resolvePlay = null; res(); });
  });
}
function radioWait(ms) { return new Promise(res => { R.resolveWait = res; R.timer = setTimeout(() => { R.resolveWait = null; res(); }, ms); }); }
function radioRateText() { return Number(R.rate).toFixed(2).replace(/0$/, '') + '×'; }
function radioSyncUI() {
  const set = (sel, val) => { const el = $(sel); if (el) el.value = val; };
  set('#radioScope', R.scopeId);
  set('#radioDiffFilter', R.diffFilter);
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
  const lwrap = $('#radioLoopWrap'); if (lwrap) lwrap.hidden = inf || (grouped && R.afterGroup === 'stop');
  const gjump = $('#radioGroupJumpRow'); if (gjump) gjump.hidden = !grouped;
  const enT = $('#radioEnToggle'), zhT = $('#radioZhToggle');
  if (enT) enT.classList.toggle('on', R.showEn);
  if (zhT) zhT.classList.toggle('on', R.showZh);
  const imb = $('#radioImmersiveBtn'); if (imb) imb.textContent = R.immersive ? '退出沉浸' : '开启';
}
function syncRadioDifficulty() {
  const el = $('#radioDifficulty'); if (!el) return;
  const it = R.items[R.idx]; if (!it) { el.innerHTML = ''; return; }
  const d = difficultyOf(it.id);
  const items = [['easy','简单'],['normal','一般'],['hard','困难']];
  el.innerHTML = items.map(([k,label]) => `<button class="diff-btn ${k}${d === k ? ' active' : ''}" data-rdiff="${k}" title="再次点击恢复未分级"><i></i><span>${label}</span>${d === k ? '<svg class="diff-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.3 4.3L19 6.8"/></svg>' : ''}</button>`).join('');
}
function radioRender() {
  const it = R.items[R.idx];
  radioSyncUI();
  if (!it) {
    $('#radioIdx').textContent = '0 / 0';
    const meta = $('#radioMeta'); if (meta) meta.textContent = '当前筛选暂无课程';
    $('#radioText').textContent = '暂无内容'; $('#radioZh').textContent = '';
    const sl = $('#radioScopeLabel'); if (sl) sl.textContent = '随身听';
    const pf = $('#radioProgressFill'); if (pf) pf.style.width = '0%';
    syncRadioDifficulty();
    setPlayButtonIcon($('#radioToggle'), !!R.playing);
    return;
  }
  const modeLabel = R.mode === 'pure_en' ? '纯英文'
    : (R.mode === 'en_zh_en' ? `英中英(英${R.enTimes}遍)` : (R.mode === 'en_pause_en' ? `英停英(英${R.enPauseTimes}遍)` : (RADIO_MODE_NAMES[R.mode] || R.mode)));
  const scopeLabel = R.scopeId === 'stage1' ? '整个第一阶段' : R.scopeId === 'moduleA' ? '英语速练 A' : R.scopeId === 'moduleB' ? '英语精练 B' : CoreLogic.scopeLabel(R.scopeId, S.stage.parts);
  const sl = $('#radioScopeLabel');
  if (sl) sl.textContent = `${scopeLabel}${R.diffFilter !== 'all' ? ' · ' + DIFF_FILTER_LABEL[R.diffFilter] : ''}`;
  $('#radioIdx').textContent = `${R.idx + 1} / ${R.items.length}`;
  const pf = $('#radioProgressFill'); if (pf) pf.style.width = `${((R.idx + 1) / R.items.length * 100).toFixed(1)}%`;
  const meta = $('#radioMeta');
  if (meta) {
    let unitText;
    if (R.unit === 'seq') unitText = R.loop ? '顺序循环' : '顺序播放';
    else {
      const g = radioGroupAt(R.idx);
      const gName = R.unit === 'one' ? '单句一组' : `5句一组（第${g[0] + 1}–${g[1] + 1}句）`;
      const rounds = R.groupRounds === Infinity ? '无限' : `${R.round}/${R.groupRounds}遍`;
      const tail = R.groupRounds === Infinity ? '本组无限' : (R.afterGroup === 'stop' ? '本组后停止' : '自动下一组');
      unitText = `${gName} · ${rounds} · ${tail}${R.loop && R.afterGroup === 'next' ? ' · 循环' : ''}`;
    }
    meta.textContent = `${modeLabel} · ${radioRateText()} · ${unitText}`;
  }
  $('#radioText').textContent = it.text;
  $('#radioZh').textContent = it.zh || '';
  $('#radioText').classList.toggle('hidden-text', !R.showEn);
  $('#radioZh').classList.toggle('hidden-text', !R.showZh);
  const im = $('#radioImmersiveMeta');
  if (im) { im.hidden = !R.immersive; im.innerHTML = `<span>${R.idx + 1} / ${R.items.length}</span><span>${escapeHtml(modeLabel)} · ${radioRateText()}</span>`; }
  syncRadioDifficulty();
  warmAround(R.items, R.idx);
  setPlayButtonIcon($('#radioToggle'), !!R.playing);
}
function finishRadio(status) { R.sessionActive = false; radioStop(); radioSaveState(status); radioRender(); }
function radioAdvance() {
  const res = RadioLogic.advance(radioState(), R.items.length);
  R.idx = res.idx; R.round = res.round;
  if (res.done) { finishRadio(res.done); return false; }
  return true;
}
async function radioLoop() {
  const token = R.token;
  while (R.playing && token === R.token) {
    const it = R.items[R.idx]; if (!it) break;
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
  setPlayButtonIcon($('#radioToggle'), true);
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
  radioStop(); radioStart(); radioRender();
}
function radioJumpGroup(d) {
  const n = R.items.length; if (!n || R.unit === 'seq') return;
  const res = RadioLogic.jumpGroup(radioState(), n, d);
  R.idx = res.idx; R.round = res.round;
  if (res.groupStart !== undefined) R.groupStart = res.groupStart;
  radioStop(); radioStart(); radioRender();
}
function radioSavePrefs() {
  try {
    localStorage.setItem(LS_RADIO_PREFS, JSON.stringify({
      v: 2, mode: R.mode, unit: R.unit, groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds,
      afterGroup: R.afterGroup, loop: R.loop, pause: R.pause, rate: R.rate, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
      showEn: R.showEn, showZh: R.showZh, diffFilter: R.diffFilter,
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
  if (typeof p.showEn === 'boolean') R.showEn = p.showEn;
  if (typeof p.showZh === 'boolean') R.showZh = p.showZh;
  if (['all','none','easy','normal','hard'].indexOf(p.diffFilter) >= 0 && !p._fromState) R.diffFilter = p.diffFilter;
}
function radioLoadPrefs() { const p = readJsonLS(LS_RADIO_PREFS, null); if (p && typeof p === 'object') radioApplyPrefs(p); }
function radioApplyState(s, opts) {
  if (!s) return;
  radioApplyPrefs(Object.assign({}, s, { _fromState: true }));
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
  const key = radioStateKey();
  const s = all[key] || (R.diffFilter === 'all' ? all[R.scopeId] : null);
  return (s && typeof s === 'object') ? s : null;
}
function radioSaveState(status) {
  if (!R.items.length) return;
  const i = Math.max(0, Math.min(R.items.length - 1, R.idx));
  const it = R.items[i]; if (!it) return;
  const all = readRadioStates();
  all[radioStateKey()] = {
    v: 2, scopeId: R.scopeId, diffFilter: R.diffFilter, status: status, idx: i, id: it.id, groupStart: R.groupStart, round: R.round,
    unit: R.unit, groupRounds: R.groupRounds === Infinity ? 'inf' : R.groupRounds, afterGroup: R.afterGroup,
    mode: R.mode, loop: R.loop, pause: R.pause, rate: R.rate, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
    showEn: R.showEn, showZh: R.showZh, updatedAt: new Date().toISOString(),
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
function loadRadioScope(scopeId, diffFilter, fallbackAll) {
  if (!scopeId || !S.scopes[scopeId]) scopeId = 'stage1';
  let filter = diffFilter;
  if (filter === undefined) {
    const prefs = readJsonLS(LS_RADIO_PREFS, null);
    filter = (prefs && ['all','none','easy','normal','hard'].indexOf(prefs.diffFilter) >= 0) ? prefs.diffFilter : 'all';
  }
  const items = getScopeItems(scopeId, filter || 'all');
  if (!items.length) {
    if (fallbackAll && filter && filter !== 'all') { toast('上次的难度筛选暂无课程，已切换到全部'); return loadRadioScope(scopeId, 'all', false); }
    toast('该范围与难度暂无课程'); radioSyncUI(); return;
  }
  const wasPlaying = R.playing;
  if (wasPlaying) radioStop();
  const prevScope = R.scopeId, prevFilter = R.diffFilter;
  R.scopeId = scopeId; R.diffFilter = filter || 'all';
  R.items = items;
  R.sessionActive = false; R.idx = 0; R.groupStart = 0; R.round = 1;
  const prefs = readJsonLS(LS_RADIO_PREFS, null); if (prefs) radioApplyPrefs(Object.assign({}, prefs, { _fromState: true }));
  const all = readRadioStates();
  const saved = all[radioStateKey()] || (R.diffFilter === 'all' ? all[R.scopeId] : null);
  if (saved) radioApplyState(saved, { resetPosition: false });
  radioSavePrefs();
  radioPopulateScopes();
  radioSyncUI();
  radioRender();
  radioShowResume();
  if (wasPlaying && R.items.length) radioStart();
}
function openRadio(scopeId) {
  if (!scopeId || !S.scopes[scopeId]) scopeId = 'stage1';
  stopPreview(); stopAudio(); try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  R.immersive = false;
  const rp = $('#radioPanel'); rp.classList.remove('immersive'); rp.hidden = false;
  $('#radioSettingsPanel').hidden = true;
  loadRadioScope(scopeId, undefined, true);
  document.getElementById('screen').dataset.page = 'radio';
}
function closeRadio() {
  radioStop();
  if (R.sessionActive) radioSaveState('paused');
  $('#radioSettingsPanel').hidden = true;
  $('#radioPanel').hidden = true;
  R.immersive = false; $('#radioPanel').classList.remove('immersive');
  // 回到之前视图（practice/home）
  if (S.view === 'practice') { $('#screen').dataset.page = 'practice'; renderItem(); }
  else { $('#screen').dataset.page = S.view || 'home'; }
}
function setRadioImmersive(v) {
  R.immersive = !!v;
  $('#radioPanel').classList.toggle('immersive', R.immersive);
  radioSyncUI(); radioRender();
  if (R.immersive) $('#radioSettingsPanel').hidden = true;
}
function bindRadioEvents() {
  radioLoadPrefs();
  $('#enterRadio').addEventListener('click', () => openRadio('stage1'));
  $('#closeRadio').addEventListener('click', closeRadio);
  $('#radioSettingsBtn').addEventListener('click', () => { radioSyncUI(); $('#radioSettingsPanel').hidden = false; });
  $('#closeRadioSettings').addEventListener('click', () => { $('#radioSettingsPanel').hidden = true; });
  $('#radioSettingsPanel').addEventListener('click', e => { if (e.target.id === 'radioSettingsPanel') $('#radioSettingsPanel').hidden = true; });
  $('#radioScope').addEventListener('change', e => { loadRadioScope(e.target.value, R.diffFilter); });
  $('#radioDiffFilter').addEventListener('change', e => { loadRadioScope(R.scopeId, e.target.value); });
  $('#radioToggle').addEventListener('click', radioToggle);
  $('#radioPrev').addEventListener('click', () => radioMoveSentence(-1));
  $('#radioNext').addEventListener('click', () => radioMoveSentence(1));
  $('#radioPrevGroup').addEventListener('click', () => radioJumpGroup(-1));
  $('#radioNextGroup').addEventListener('click', () => radioJumpGroup(1));
  $('#radioDifficulty').addEventListener('click', async e => {
    const b = e.target.closest('[data-rdiff]'); if (!b || !R.items[R.idx]) return;
    const it = R.items[R.idx];
    const curD = difficultyOf(it.id);
    const next = curD === b.dataset.rdiff ? null : b.dataset.rdiff;
    await setItemDifficulty(it, next);
    syncRadioDifficulty(); // 当前播放队列保持稳定
  });
  $('#radioEnToggle').addEventListener('click', () => { R.showEn = !R.showEn; radioSavePrefs(); radioRender(); });
  $('#radioZhToggle').addEventListener('click', () => { R.showZh = !R.showZh; radioSavePrefs(); radioRender(); });
  $('#radioBody').addEventListener('click', () => { if (R.immersive) setRadioImmersive(false); });
  $('#radioImmersiveBtn').addEventListener('click', () => setRadioImmersive(!R.immersive));
  $('#resumeBtn').addEventListener('click', () => {
    const s = currentRadioSavedState(); if (!s) return;
    radioApplyState(s, { resetPosition: false });
    if (s.status === 'group_done') { if (R.unit !== 'seq') { R.idx = radioGroupAt(R.idx)[0]; R.round = 1; } R.sessionActive = true; }
    else R.sessionActive = true;
    $('#resumeBox').hidden = true; radioSyncUI(); radioRender(); radioStart();
  });
  $('#resumeFreshBtn').addEventListener('click', () => {
    const s = currentRadioSavedState(); if (s) radioApplyState(s, { resetPosition: true }); else { R.idx = 0; R.groupStart = 0; R.round = 1; }
    R.sessionActive = false; $('#resumeBox').hidden = true; radioSyncUI(); radioRender(); radioStart();
  });
  $$('#radioModes .state').forEach(b => b.addEventListener('click', () => {
    const m = b.dataset.rm; if (!RADIO_MODE_NAMES[m] || R.mode === m) return;
    R.mode = m; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioUnits .state').forEach(b => b.addEventListener('click', () => {
    const u = b.dataset.unit; if (['seq','one','five'].indexOf(u) < 0 || R.unit === u) return;
    const wasPlaying = R.playing; if (wasPlaying) radioStop();
    R.unit = u; R.sessionActive = false; R.round = 1; R.groupStart = (u === 'seq') ? 0 : R.idx;
    radioSavePrefs(); if (wasPlaying) radioStart(); else radioRender();
  }));
  $$('#radioRounds .state').forEach(b => b.addEventListener('click', () => {
    R.groupRounds = b.dataset.rounds === 'inf' ? Infinity : (Number(b.dataset.rounds) || 1);
    if (R.groupRounds !== Infinity && R.unit !== 'seq' && R.round > R.groupRounds) { R.round = 1; R.idx = radioGroupAt(R.idx)[0]; }
    radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender();
  }));
  $$('#radioAfter .state').forEach(b => b.addEventListener('click', () => { R.afterGroup = b.dataset.after === 'stop' ? 'stop' : 'next'; radioSavePrefs(); radioRender(); }));
  $('#radioPause').addEventListener('change', e => { const v = Number(e.target.value); R.pause = ([0,1,2,4].indexOf(v) >= 0) ? v : 1; radioSavePrefs(); radioRender(); });
  $('#radioRate').addEventListener('change', e => { const v = Number(e.target.value); R.rate = RADIO_RATES.indexOf(v) >= 0 ? v : 1; try { radioAudio.playbackRate = R.rate; } catch (err) {} radioSavePrefs(); radioRender(); });
  $('#radioEnTimes').addEventListener('change', e => { R.enTimes = Number(e.target.value) === 1 ? 1 : 2; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); });
  $('#radioEnPauseTimes').addEventListener('change', e => { const v = Number(e.target.value); R.enPauseTimes = ([1,2,3].indexOf(v) >= 0) ? v : 1; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); });
  $('#radioLoop').addEventListener('change', e => { R.loop = e.target.checked; radioSavePrefs(); radioRender(); });
}

/* ---------- 听写训练（横线直填，逐字母自动跳格；无语音识别） ---------- */
const dictAudio = new Audio();
preservePitch(dictAudio);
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

/* ---------- 离线资源（Cache Storage）：整阶段队列 / 暂停继续 / 只补缺失 / 失败重试 / 持久化 ---------- */
const OFFLINE = { status: null, queue: [], paused: false, running: false, current: null, gen: 0, loaded: false, timer: null };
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
function stageMb() {
  const st = (S.stage && S.stage.stats) || { enBytes: 10720224, zhBytes: 12761424 };
  const en = st.enBytes / 1048576, zh = st.zhBytes / 1048576, all = (st.enBytes + st.zhBytes) / 1048576;
  return { en: en.toFixed(2) + 'MB', zh: zh.toFixed(2) + 'MB', all: all.toFixed(2) + 'MB' };
}
function offlineLoad() {
  OFFLINE.loaded = true;
  const o = readJsonLS(LS_OFFLINE, null);
  OFFLINE.queue = []; OFFLINE.paused = false; OFFLINE.current = null;
  if (o && o.v === 2 && Array.isArray(o.queue)) {
    const validParts = new Set(S.stage ? S.stage.parts.map(p => p.part) : [1,2,3,4,5,6,7,8,9,10]);
    const seen = new Set();
    o.queue.forEach(e => {
      const part = Number(e && e.part);
      if (!validParts.has(part) || seen.has(part)) return;
      seen.add(part);
      const st = (e.state === 'error' || e.state === 'paused') ? e.state : 'pending';
      OFFLINE.queue.push({ part, state: st, error: e.error || '', done: 0, total: 0 });
    });
    OFFLINE.paused = !!o.paused || OFFLINE.queue.length > 0; // 载入后不自动开跑，等用户点继续
    if (OFFLINE.queue.length && OFFLINE.queue[0].state === 'running') OFFLINE.queue[0].state = 'paused';
  }
}
function offlineSave() {
  writeJsonLS(LS_OFFLINE, {
    v: 2, paused: OFFLINE.paused,
    queue: OFFLINE.queue.map(e => ({ part: e.part, state: e.state, error: e.error || '' })),
    savedAt: new Date().toISOString(),
  });
}
function offlineJobForPart(part) {
  if (!OFFLINE.loaded) offlineLoad();
  const e = OFFLINE.queue.find(x => x.part === Number(part));
  if (!e) return null;
  return { part: e.part, state: OFFLINE.paused && e.state !== 'error' ? (OFFLINE.running ? e.state : 'paused') : e.state, error: e.error, done: e.done, total: e.total };
}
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
function offlineSummaryHTML() {
  const s = OFFLINE.status, m = stageMb();
  if (!s) return '正在检查离线状态…';
  if (!s.supported) return '当前环境不支持 Cache Storage 离线缓存。';
  const doneParts = Object.values(s.parts || {}).filter(p => p.complete).length;
  const totalParts = S.stage ? S.stage.parts.length : 10;
  return `<b>第一阶段离线包</b>：英文 ${m.en} + 中文 ${m.zh} = ${m.all}<br>` +
    `整个第一阶段：已缓存 ${s.all.have} / ${s.all.total} 个音频文件 · 已完整下载 ${doneParts} / ${totalParts} 部分（${s.all.complete ? '已完整离线' : '未完整离线'}）`;
}
function offlineHomeSummaryText() {
  const s = OFFLINE.status, m = stageMb();
  if (!s) return '正在检查离线状态…';
  if (!s.supported) return '当前环境不支持离线缓存';
  if (OFFLINE.running || OFFLINE.queue.length) {
    const cur = OFFLINE.current;
    if (OFFLINE.running && cur && cur.total) return `离线下载中 ${cur.done}/${cur.total} · 队列 ${OFFLINE.queue.length} 部分`;
    if (OFFLINE.running) return `离线下载中 · 队列 ${OFFLINE.queue.length} 部分`;
    return OFFLINE.paused ? `离线队列已暂停 · 还有 ${OFFLINE.queue.length} 部分` : `离线队列 ${OFFLINE.queue.length} 部分`;
  }
  if (s.all.complete) return `整个第一阶段已完整离线（${m.en}+${m.zh}=${m.all}）`;
  const doneParts = Object.values(s.parts).filter(p => p.complete).length;
  return `离线：已完整下载 ${doneParts} / ${(S.stage ? S.stage.parts.length : 10)} 部分 · 音频 ${s.all.have}/${s.all.total}`;
}
function updateOfflineHomeUI() {
  const el = $('#homeOfflineSummary'); if (!el || !S.stage) return;
  const s = OFFLINE.status;
  if (!s) { el.textContent = '检查中…'; el.className = ''; return; }
  if (!s.supported) { el.textContent = '当前环境不支持离线缓存'; el.className = 'warn'; return; }
  el.textContent = offlineHomeSummaryText();
  el.className = (s.all.complete && !OFFLINE.queue.length) ? 'ok' : (OFFLINE.running ? 'warn' : '');
}
async function refreshOfflineStatus() {
  if (!OFFLINE.loaded) offlineLoad();
  OFFLINE.status = await computeOfflineStatus();
  updateOfflineHomeUI();
  if (S.view === 'parts') renderPartsList();
  if (!$('#offlinePanel').hidden) renderOfflinePanel();
}
function offlineProgressText() {
  if (OFFLINE.running) {
    const cur = OFFLINE.current;
    if (cur && cur.part) {
      const entry = OFFLINE.queue.find(x => x.part === cur.part);
      if (cur.total) return `第${cur.part}部分下载中 ${cur.done}/${cur.total}（只下载缺失文件）`;
      return `第${cur.part}部分：准备下载（只下载缺失文件）…`;
    }
    return '准备下载…';
  }
  if (OFFLINE.queue.length && OFFLINE.paused) {
    const errs = OFFLINE.queue.filter(e => e.state === 'error').length;
    return `队列已暂停：剩余 ${OFFLINE.queue.length} 部分` + (errs ? `（${errs} 部分有失败，可点「继续」重试）` : '') + '。点击「▶ 继续未完成下载」只补缺失文件。';
  }
  const s = OFFLINE.status;
  if (s && s.supported && s.all.complete) return '整个第一阶段已完整离线，可离线使用。';
  if (s && s.supported) return '可点击「下载整个第一阶段」，也可按部分加入队列连续下载。';
  return '';
}
function offlineProgressPercent() {
  const s = OFFLINE.status;
  if (OFFLINE.running && OFFLINE.current && OFFLINE.current.total) return Math.round(OFFLINE.current.done / OFFLINE.current.total * 100);
  if (s && s.supported && s.all.total) return Math.round(s.all.have / s.all.total * 100);
  return 0;
}
function offlineProgressSnapshot() {
  const list = $('#offlinePartsList');
  let maxDone = 0, total = 0;
  // 队列多部分时：已缓存数 + 当前部分进度 作为总指标较复杂，面板用当前部分进度；无任务用全局缓存比例
  return { pct: offlineProgressPercent() };
}
function offlineUpdateUI() {
  const s = OFFLINE.status;
  const sum = $('#offlineSummary'); if (sum) sum.innerHTML = offlineSummaryHTML();
  const bar = $('#offlineProgressBar');
  if (bar) {
    let pct = offlineProgressPercent();
    if (OFFLINE.running && OFFLINE.current && OFFLINE.current.total) pct = Math.round(OFFLINE.current.done / OFFLINE.current.total * 100);
    bar.style.width = pct + '%';
  }
  const pt = $('#offlineProgress'); if (pt) pt.textContent = offlineProgressText();
  const dl = $('#downloadAllBtn'); if (dl) { dl.disabled = OFFLINE.running; dl.textContent = OFFLINE.running ? '⬇ 下载中…' : (s && s.all.complete && !OFFLINE.queue.length ? '✓ 已全部离线（可检查修复）' : '⬇ 下载整个第一阶段'); }
  const pause = $('#offlinePauseBtn');
  if (pause) {
    // 运行中可暂停；暂停后由「继续未完成下载」或此按钮继续
    pause.hidden = !(OFFLINE.running || (OFFLINE.paused && OFFLINE.queue.some(e => e.state === 'paused')));
    pause.disabled = false;
    pause.textContent = (OFFLINE.running && !OFFLINE.paused) ? '⏸ 暂停' : '▶ 继续';
  }
  const rs = $('#offlineResumeBtn');
  if (rs) {
    const hasUnfinished = OFFLINE.queue.length > 0 && !OFFLINE.running;
    rs.hidden = !hasUnfinished;
    const errs = OFFLINE.queue.filter(e => e.state === 'error').length;
    rs.textContent = errs && OFFLINE.queue.every(e => e.state === 'error') ? '↻ 重试失败下载' : '▶ 继续未完成下载';
  }
  const del = $('#deleteAllBtn'); if (del) del.disabled = OFFLINE.running;
  const rep = $('#offlineRepairBtn'); if (rep) rep.disabled = OFFLINE.running;
  const list = $('#offlinePartsList');
  if (list && S.stage) {
    list.innerHTML = S.stage.parts.map(p => {
      const st = (s && s.parts && s.parts[p.part]) || { total: 0, have: 0, complete: false };
      const job = offlineJobForPart(p.part);
      let label = st.complete ? '已下载' : (st.have ? `部分 ${st.have}/${st.total}` : '未下载');
      let extra = '';
      if (job) {
        if (job.state === 'running') { extra = job.total ? ` · 下载中 ${job.done}/${job.total}` : ' · 下载中…'; label = '队列中'; }
        else if (job.state === 'pending') { label = '排队中'; }
        else if (job.state === 'paused') { label = '已暂停'; }
        else if (job.state === 'error') { label = '失败：' + (job.error || '网络错误'); }
      }
      const btn = job
        ? (job.state === 'error' ? `<button class="btn" data-oretry="${p.part}">重试</button>` : `<button class="btn" disabled>${job.state === 'pending' ? '排队中' : job.state === 'paused' ? '已暂停' : '下载中'}</button>`)
        : `<button class="btn" data-odl="${p.part}" ${OFFLINE.running ? 'disabled' : ''}>${st.complete ? '删除' : (st.have ? '补全' : '下载')}</button>`;
      return `<div class="offline-row">
        <div class="ol-title">第${p.part}部分 · ${escapeHtml(p.title)}<div class="ol-sub">${p.total} 句 · ${st.total} 个音频文件 · ${escapeHtml(label + extra)}</div></div>
        ${btn}
      </div>`;
    }).join('');
  }
  // 部分列表徽标/按钮同步
  if (S.stage && S.view === 'parts') renderPartsList();
}
function renderOfflinePanel() {
  if (!OFFLINE.loaded) offlineLoad();
  offlineUpdateUI();
}
function offlineScheduleUI() {
  if (OFFLINE.timer) return;
  OFFLINE.timer = setTimeout(() => { OFFLINE.timer = null; offlineUpdateUI(); }, 80);
}
async function offlineFetchOne(url) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '?'));
      return res;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('下载失败');
}
async function offlineDownloadPart(entry, onProgress) {
  if (!offlineSupported()) throw new Error('当前环境不支持离线缓存');
  const gen = OFFLINE.gen;
  const cache = await caches.open(AUDIO_CACHE);
  const urls = Array.from(new Set(partResourceIds(entry.part).map(urlForRes).filter(Boolean)));
  const existing = new Set((await cache.keys()).map(r => r.url));
  const todo = urls.filter(u => !existing.has(u));
  if (!todo.length) { onProgress(0, 0); return 0; }
  let done = 0, errors = 0, stopped = false;
  const total = todo.length;
  entry.total = total; entry.done = 0;
  const worker = async () => {
    while (!stopped) {
      if (OFFLINE.paused || OFFLINE.gen !== gen) { stopped = true; break; }
      const u = todo.shift(); if (!u) break;
      try {
        const res = await offlineFetchOne(u);
        if (OFFLINE.gen !== gen) { stopped = true; break; }
        await cache.put(u, res);
      } catch (e) { errors++; }
      done++;
      entry.done = done;
      onProgress(done, total);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (OFFLINE.gen !== gen) return 0;
  if (OFFLINE.paused) return { paused: true, errors, total: urls.length };
  if (errors) throw new Error(`${errors} 个音频下载失败，点击重试或「只补缺失 / 检查修复」`);
  return total - todo.length;
}
async function offlineProcess() {
  if (OFFLINE.running) return;
  if (!OFFLINE.queue.some(e => e.state === 'pending')) { OFFLINE.paused = OFFLINE.queue.length > 0; offlineSave(); offlineUpdateUI(); return; }
  OFFLINE.running = true; OFFLINE.paused = false; offlineSave(); offlineUpdateUI();
  const gen = OFFLINE.gen;
  try {
    while (OFFLINE.gen === gen && !OFFLINE.paused) {
      const entry = OFFLINE.queue.find(e => e.state === 'pending');
      if (!entry) break;
      entry.state = 'running'; entry.error = ''; entry.done = 0; entry.total = 0;
      OFFLINE.current = { part: entry.part, done: 0, total: 0 };
      offlineSave(); offlineUpdateUI();
      try {
        const res = await offlineDownloadPart(entry, (done, total) => {
          if (OFFLINE.current) { OFFLINE.current.done = done; OFFLINE.current.total = total; }
          offlineScheduleUI();
        });
        if (OFFLINE.gen !== gen) break;
        if (res && res.paused) {
          if (OFFLINE.paused) { entry.state = 'paused'; OFFLINE.current = null; offlineSave(); break; }
          // 用户在暂停瞬间又点了继续：保留队列项，下一轮只补剩余缺失文件
          entry.state = 'pending'; OFFLINE.current = null; offlineSave(); continue;
        }
        // 完成：重新计算缓存状态并移除队列项
        OFFLINE.queue = OFFLINE.queue.filter(e => e !== entry);
        OFFLINE.current = null;
        OFFLINE.status = await computeOfflineStatus();
        toast(res ? `第${entry.part}部分离线下载完成` : `第${entry.part}部分已经离线（只补缺失）`);
        offlineSave(); offlineUpdateUI();
        if (OFFLINE.timer) { clearTimeout(OFFLINE.timer); OFFLINE.timer = null; }
      } catch (e) {
        if (OFFLINE.gen !== gen) break;
        entry.state = 'error'; entry.error = (e && e.message) || String(e); entry.part = entry.part;
        OFFLINE.current = null;
        offlineSave(); offlineUpdateUI();
      }
    }
  } finally {
    if (OFFLINE.gen === gen) {
      OFFLINE.running = false; OFFLINE.current = null;
      if (OFFLINE.paused && OFFLINE.queue.some(e => e.state === 'running')) OFFLINE.queue.forEach(e => { if (e.state === 'running') e.state = 'paused'; });
      OFFLINE.status = await computeOfflineStatus();
      offlineSave(); offlineUpdateUI(); updateOfflineHomeUI();
      if (S.view === 'home') renderHome();
    }
  }
}
function enqueuePart(part) {
  part = Number(part);
  if (!S.stage || !S.stage.parts.some(p => p.part === part)) return;
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (!OFFLINE.loaded) offlineLoad();
  const st = OFFLINE.status && OFFLINE.status.parts && OFFLINE.status.parts[part];
  if (st && st.complete && !OFFLINE.queue.some(e => e.part === part)) { toast(`第${part}部分已经完整离线`); return; }
  const exist = OFFLINE.queue.find(e => e.part === part);
  if (exist) {
    if (exist.state === 'error') { exist.state = 'pending'; exist.error = ''; }
    else if (OFFLINE.running || !OFFLINE.paused) { toast(`第${part}部分已在下载队列中`); return; }
  } else {
    OFFLINE.queue.push({ part, state: 'pending', error: '', done: 0, total: 0 });
  }
  OFFLINE.paused = false;
  offlineSave(); offlineUpdateUI();
  offlineProcess();
}
function enqueueAll() {
  if (!S.stage) return;
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (!OFFLINE.loaded) offlineLoad();
  const s = OFFLINE.status;
  const incomplete = S.stage.parts.filter(p => !(s && s.parts && s.parts[p.part] && s.parts[p.part].complete));
  // 队列中已有 error/paused 的也纳入重试
  OFFLINE.queue.forEach(e => { if (e.state === 'error' || e.state === 'paused') { e.state = 'pending'; e.error = ''; } });
  let added = 0;
  incomplete.forEach(p => {
    if (!OFFLINE.queue.some(e => e.part === p.part)) { OFFLINE.queue.push({ part: p.part, state: 'pending', error: '', done: 0, total: 0 }); added++; }
    else { const e = OFFLINE.queue.find(x => x.part === p.part); if (e.state !== 'pending') { e.state = 'pending'; e.error = ''; } }
  });
  if (!OFFLINE.queue.length) { toast('整个第一阶段已完整离线，可点「只补缺失 / 检查修复」检查'); offlineUpdateUI(); return; }
  OFFLINE.queue.sort((a, b) => a.part - b.part);
  OFFLINE.paused = false;
  offlineSave(); offlineUpdateUI();
  if (added) toast(`已加入离线队列：${added} 个部分（共 ${OFFLINE.queue.length} 部分）`);
  offlineProcess();
}
function offlinePauseToggle() {
  if (OFFLINE.running && !OFFLINE.paused) {
    OFFLINE.paused = true;
    OFFLINE.queue.forEach(e => { if (e.state === 'pending') e.state = 'paused'; });
    const cur = OFFLINE.queue.find(e => e.state === 'running');
    if (cur) cur.state = 'paused';
    OFFLINE.current = null;
    offlineSave(); offlineUpdateUI();
    toast('离线下载已暂停，进度已保存；点「继续未完成下载」只补缺失文件');
    return;
  }
  offlineResume();
}
function offlineResume() {
  if (!OFFLINE.queue.length) { toast('没有未完成的离线下载'); return; }
  OFFLINE.queue.forEach(e => { e.state = 'pending'; e.error = ''; });
  OFFLINE.paused = false;
  offlineSave(); offlineUpdateUI();
  if (OFFLINE.running) return; // 旧的下载循环会继续处理 pending（只补缺失）
  offlineProcess();
}
async function offlineRepair() {
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (OFFLINE.running) { toast('正在下载中，暂停后可检查修复'); return; }
  OFFLINE.status = await computeOfflineStatus();
  if (!OFFLINE.status.supported) { toast('当前环境不支持离线缓存'); return; }
  if (OFFLINE.status.all.complete && !OFFLINE.queue.length) {
    toast('检查完成：整个第一阶段音频已完整离线，无需补齐');
    offlineUpdateUI(); updateOfflineHomeUI(); return;
  }
  // 只把缺失的部分加入队列；已有错误/暂停保留并重置为待下载
  const incomplete = S.stage.parts.filter(p => !OFFLINE.status.parts[p.part].complete);
  OFFLINE.queue.forEach(e => { if (e.state === 'error' || e.state === 'paused') { e.state = 'pending'; e.error = ''; } });
  let added = 0;
  incomplete.forEach(p => { if (!OFFLINE.queue.some(e => e.part === p.part)) { OFFLINE.queue.push({ part: p.part, state: 'pending', error: '', done: 0, total: 0 }); added++; } });
  OFFLINE.queue.sort((a, b) => a.part - b.part);
  if (!OFFLINE.queue.length) { toast('检查完成：没有缺失音频'); offlineUpdateUI(); return; }
  OFFLINE.paused = false; OFFLINE.running = false;
  offlineSave(); offlineUpdateUI();
  toast(`检查修复：已加入 ${OFFLINE.queue.length} 个缺失部分（只下载缺失文件）`);
  offlineProcess();
}
async function deletePart(part) {
  part = Number(part);
  if (OFFLINE.running && OFFLINE.queue.some(e => e.part === part)) { toast('该部分正在下载，请先暂停或稍候'); return; }
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  const existing = OFFLINE.queue.find(e => e.part === part);
  if (existing) { OFFLINE.queue = OFFLINE.queue.filter(e => e !== existing); offlineSave(); offlineUpdateUI(); }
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
  finally { await refreshOfflineStatus(); offlineUpdateUI(); }
}
async function deleteAllOffline() {
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  OFFLINE.gen++;
  OFFLINE.queue = []; OFFLINE.paused = false; OFFLINE.current = null;
  OFFLINE.running = false;
  offlineSave();
  try {
    await caches.delete(AUDIO_CACHE);
    if (OFFLINE.timer) { clearTimeout(OFFLINE.timer); OFFLINE.timer = null; }
    toast('已删除全部离线音频缓存和下载队列');
  } catch (e) { toast('删除失败：' + (e.message || e)); }
  OFFLINE.status = await computeOfflineStatus();
  offlineUpdateUI(); updateOfflineHomeUI();
  if (S.view === 'home') renderHome();
  if (S.view === 'parts') renderPartsList();
}
function openOffline() {
  closeAllPanels();
  if (!OFFLINE.loaded) offlineLoad();
  $('#offlinePanel').hidden = false;
  renderOfflinePanel();
  refreshOfflineStatus();
}
function bindOfflineEvents() {
  $('#offlineBtn').addEventListener('click', openOffline);
  $('#closeOffline').addEventListener('click', () => { $('#offlinePanel').hidden = true; });
  $('#offlinePanel').addEventListener('click', e => { if (e.target.id === 'offlinePanel') $('#offlinePanel').hidden = true; });
  $('#downloadAllBtn').addEventListener('click', enqueueAll);
  $('#offlinePauseBtn').addEventListener('click', offlinePauseToggle);
  $('#offlineResumeBtn').addEventListener('click', offlineResume);
  $('#offlineRepairBtn').addEventListener('click', offlineRepair);
  $('#deleteAllBtn').addEventListener('click', deleteAllOffline);
  $('#offlinePartsList').addEventListener('click', async e => {
    const rt = e.target.closest('[data-oretry]');
    if (rt) { const part = Number(rt.dataset.oretry); const en = OFFLINE.queue.find(x => x.part === part); if (en) { en.state = 'pending'; en.error = ''; } OFFLINE.paused = false; offlineSave(); offlineUpdateUI(); offlineProcess(); return; }
    const b = e.target.closest('[data-odl]'); if (!b) return;
    const part = Number(b.dataset.odl);
    const st = OFFLINE.status && OFFLINE.status.parts && OFFLINE.status.parts[part];
    if (st && st.complete) deletePart(part); else enqueuePart(part);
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

/* ---------- 弹层统一关闭 / 键盘快捷键 ---------- */
function anyPanelOpen() {
  if (typeof D !== 'undefined' && D && D.open) return true;
  return ['#practiceSettingsPanel', '#toolsPanel', '#recordsPanel', '#offlinePanel', '#radioSettingsPanel'].some(sel => {
    const el = $(sel); return el && !el.hidden;
  });
}
function closeAllPanels() {
  ['#practiceSettingsPanel', '#recordsPanel', '#offlinePanel', '#radioSettingsPanel', '#shortcutHelp'].forEach(sel => {
    const el = $(sel); if (el) el.hidden = true;
  });
  const tools = $('#toolsPanel');
  if (tools && !tools.hidden) closeTools();
  if (typeof D !== 'undefined' && D && D.open) dictClose();
}
function toggleShortcutHelp(force) {
  const el = $('#shortcutHelp'); if (!el) return;
  el.hidden = (typeof force === 'boolean') ? !force : !el.hidden;
}
function bindKeyboard() {
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.isComposing || e.keyCode === 229) return;
    const t = e.target;
    const tag = (t && t.tagName || '').toLowerCase();
    const editable = tag === 'input' || tag === 'textarea' || tag === 'select' || !!(t && t.isContentEditable);
    const help = $('#shortcutHelp');
    if (e.key === 'Escape') {
      if (editable) {
        if (typeof D !== 'undefined' && D && D.open) { e.preventDefault(); dictClose(); return; }
        if (tag === 'input' && t && typeof t.blur === 'function') t.blur();
        return;
      }
      if (help && !help.hidden) { help.hidden = true; e.preventDefault(); return; }
      const rsp = $('#radioSettingsPanel');
      if (rsp && !rsp.hidden) { rsp.hidden = true; e.preventDefault(); return; }
      if (!$('#practiceSettingsPanel').hidden || !$('#toolsPanel').hidden || !$('#recordsPanel').hidden || !$('#offlinePanel').hidden) {
        closeAllPanels(); e.preventDefault(); return;
      }
      if (typeof D !== 'undefined' && D && D.open) { dictClose(); e.preventDefault(); return; }
      if (!$('#radioPanel').hidden) {
        if (R.immersive) setRadioImmersive(false); else closeRadio();
        e.preventDefault(); return;
      }
      if (S.view !== 'home') { e.preventDefault(); goBack(); }
      return;
    }
    if (editable) return;
    if (e.key === '?') { if (help) { e.preventDefault(); help.hidden = !help.hidden; } return; }
    if (help && !help.hidden) return;
    if (anyPanelOpen()) return;
    if (e.key === 'Enter' && t && t.closest && t.closest('button, a, [role="button"]')) return; // 回车保留按钮原生触发
    // 随身听页面
    if (!$('#radioPanel').hidden) {
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); radioToggle(); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); radioMoveSentence(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); radioMoveSentence(1); return; }
      const k = e.key.toLowerCase();
      if (k === 'r') { e.preventDefault(); if (R.playing) { radioStop(); radioStart(); } else radioStart(); radioRender(); return; }
      if (k === 'e') { e.preventDefault(); R.showEn = !R.showEn; radioSavePrefs(); radioRender(); return; }
      if (k === 'c') { e.preventDefault(); R.showZh = !R.showZh; radioSavePrefs(); radioRender(); return; }
      if (k === '1' || k === '2' || k === '3') {
        e.preventDefault();
        const it = R.items[R.idx]; if (!it) return;
        const map = { '1': 'easy', '2': 'normal', '3': 'hard' };
        const next = difficultyOf(it.id) === map[k] ? null : map[k];
        setItemDifficulty(it, next).then(() => syncRadioDifficulty());
        return;
      }
      return;
    }
    if (S.view !== 'practice') return;
    if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      if (!audio.paused && !audio.ended) { audio.pause(); syncTransport(); }
      else playCurrentPrompt(currentPracticeRate());
      return;
    }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1, true); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1, true); return; }
    const k = e.key.toLowerCase();
    if (k === 'r') { e.preventDefault(); playCurrentPrompt(currentPracticeRate()); return; }
    const map = { e: 'en', c: 'zh', p: 'ipa', g: 'chunk', s: 'slow' };
    if (map[k]) {
      e.preventDefault();
      const it = S.practice.items[S.practice.idx];
      if (it && hintAvailable(map[k], it)) toggleHint(map[k]);
      else toast('该提示当前不可用');
      return;
    }
    if (k === '1' || k === '2' || k === '3') { e.preventDefault(); setLiveDifficulty({ '1': 'easy', '2': 'normal', '3': 'hard' }[k]); return; }
  });
}

/* ---------- 调试/验收接口（只读状态 + 触发页面已有功能） ---------- */
function exposeDebug() {
  window.__M1 = {
    version: APP_VERSION,
    snapshot: () => ({
      view: S.view, scopeId: S.practice.scopeId, idx: S.practice.idx, total: S.practice.items.length,
      isSpeed: S.practice.isSpeed, diffFilter: S.practice.diffFilter, direction: S.practice.direction, more: S.practice.more,
      currentId: S.practice.items[S.practice.idx] ? S.practice.items[S.practice.idx].id : null,
      cur: cur ? { difficulty: cur.difficulty, listen: cur.listen, independent: cur.listenIndependent, hints: cur.hints.slice(), visibleHints: (cur.visibleHints || []).slice(), retest: cur.retest, speak: cur.speak, plays: cur.plays } : null,
      radio: { scope: R.scopeId, diffFilter: R.diffFilter, idx: R.idx, playing: R.playing, mode: R.mode, rate: R.rate, total: R.items.length, sessionActive: R.sessionActive, showEn: R.showEn, showZh: R.showZh, immersive: R.immersive },
      dict: { open: D.open, idx: D.idx, done: D.done, sel: D.sel, plays: D.plays, session: D.session ? { words: D.session.words, filled: D.session.filled, keys: D.session.keys } : null },
      offline: OFFLINE.status, busy: OFFLINE.running,
      offlineQueue: OFFLINE.queue.map(x => ({ part: x.part, state: x.state, error: x.error, done: x.done, total: x.total })),
      offlinePaused: OFFLINE.paused,
      ui: { size: S.ui.size, theme: S.ui.theme },
      lastAudioPath,
      lastRadioPath,
      audio: { paused: audio.paused, currentTime: audio.currentTime, playbackRate: audio.playbackRate, preservesPitch: audio.preservesPitch, readyState: audio.readyState, src: audio.src ? audio.src.split('/').slice(-3).join('/') : '', path: lastAudioPath },
      radioAudio: { paused: radioAudio.paused, currentTime: radioAudio.currentTime, playbackRate: radioAudio.playbackRate, preservesPitch: radioAudio.preservesPitch, src: radioAudio.src ? radioAudio.src.split('/').slice(-3).join('/') : '', path: lastRadioPath, error: radioAudio.error ? radioAudio.error.code : null },
      scopes: Object.fromEntries(Object.keys(S.scopes).map(k => [k, S.scopes[k].length])),
      courseVersion: S.stage ? S.stage.courseVersion : null,
      indexVersion: S.stage ? S.stage.indexVersion : null,
      stats: S.stage ? S.stage.stats : null,
    }),
    getRecords: allRecords,
    buildBackup,
    parseLegacy: (payload) => CoreLogic.previewLegacyMigration(payload, S.legacyMap),
    showLegacyPreview,
    openPractice, openCatalog, openRadio, loadRadioScope, openParts,
    downloadPart: enqueuePart, downloadAll: enqueueAll, deletePart, deleteAllOffline, refreshOfflineStatus,
    enqueuePart, enqueueAll, offlinePauseToggle, offlineResume, offlineRepair,
    renderHome, radioRender, closeAllPanels, closeRadio,
  };
}

/* ---------- 启动 ---------- */
async function boot() {
  bindPressFeedback();
  bindKeyboard();
  S.ui = readUiPrefs();
  applyUiToScreen();
  S.practice.more = readMorePref();
  $('#backBtn').addEventListener('click', goBack);
  $('#continueCard').addEventListener('click', () => {
    const last = readLastScope();
    if (last) openPractice(last.scopeId, last.id); else openPractice('moduleB');
  });
  $('#openCatalogBtn').addEventListener('click', openParts);
  $('#enterA').addEventListener('click', () => openPractice('moduleA'));
  $('#enterB').addEventListener('click', () => openPractice('moduleB'));
  $('#enterRadio').addEventListener('click', () => openRadio('stage1'));
  $('#enterSamples').addEventListener('click', () => openPractice('samples'));
  const sb = $('#shortcutBtn'); if (sb) sb.addEventListener('click', () => toggleShortcutHelp());
  const sc = $('#shortcutClose'); if (sc) sc.addEventListener('click', () => toggleShortcutHelp(false));
  const sh = $('#shortcutHelp'); if (sh) sh.addEventListener('click', e => { if (e.target.id === 'shortcutHelp') toggleShortcutHelp(false); });
  bindPartsEvents();
  bindCatalogEvents();
  bindPracticeEvents();
  bindRecordEvents();
  bindDictEvents();
  bindRadioEvents();
  bindOfflineEvents();
  loadPracticeRate();
  try {
    const [stage, resources, samples, storedRecords] = await Promise.all([
      fetch('data/stage1.json').then(r => { if (!r.ok) throw new Error('stage1 http ' + r.status); return r.json(); }),
      fetch('data/resources.json').then(r => { if (!r.ok) throw new Error('resources http ' + r.status); return r.json(); }),
      fetch('data/samples.json').then(r => { if (!r.ok) throw new Error('samples http ' + r.status); return r.json(); }),
      storeAll().catch(() => []),
    ]);
    S.stage = stage; S.resources = resources; S.samples = samples;
    S.legacyMap = stage.legacyMap || {};
    (storedRecords || []).forEach(r => { if (r && r.id) { RECORDS_MAP[r.id] = r; MEM[r.id] = r; } });
    S.scopes = CoreLogic.buildScopeLists(stage, samples);
    offlineLoad();
    radioPopulateScopes();
    exposeDebug();
    setView('home');
    refreshOfflineStatus().catch(() => {});
    document.documentElement.dataset.ready = '1';
  } catch (e) {
    document.body.innerHTML = '<p style="padding:24px">加载课程数据失败：' + escapeHtml(e.message || e) + '。请通过本地服务器打开应用目录，不要直接双击 HTML。</p>';
  }
}
boot();
})();
