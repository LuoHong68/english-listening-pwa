(() => {
'use strict';
const M1_ERRORS = [];
try { window.addEventListener('error', e => { if (M1_ERRORS.length < 30) M1_ERRORS.push((e.message || 'error') + ' @' + (e.filename || '').split('/').slice(-1)[0] + ':' + (e.lineno || 0)); }); window.addEventListener('unhandledrejection', e => { if (M1_ERRORS.length < 30) M1_ERRORS.push('reject: ' + ((e.reason && e.reason.message) || e.reason)); }); } catch (e) {}
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const APP_VERSION = 'm1-3.2-test.27';
const AUDIO_CACHE = 'm1-unified-test-audio-v1';

/* ---------- 持久化：IndexedDB（独立于旧应用），失败退回 localStorage ---------- */
const DB_NAME = 'm1_test_unified_v1', STORE = 'records', LS_KEY = 'm1_test_records_v1';
const LS_POS = 'm1_test_practice_pos_v1', LS_RADIO_STATES = 'm1_test_radio_states_v1', LS_RADIO_PREFS = 'm1_test_radio_prefs_v1', LS_RATE = 'm1_test_practice_rate_v1';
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
const LS_UI='m1_test_ui_prefs_v1', LS_FILTERS='m1_test_practice_filter_v1', LS_MORE='m1_test_more_expanded_v1', LS_OFFLINE='m1_test_offline_queue_v1', LS_LAST_SCOPE='m1_test_last_scope_v1';
const LS_HOME_STAGE = 'm1_test_home_stage_v1';
const LS_OFFLINE_LOCK = 'm1_test_offline_lock_v1';
const TAB_ID = 'tab_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
const STAGE_ORDER = ['stage1', 'stage2', 'stage3', 'stage4'];
const STAGE_DATA_FILES = { stage1: 'data/stage1.json', stage2: 'data/stage2.json', stage3: 'data/stage3.json', stage4: 'data/stage4.json' };
const STAGE_RESOURCE_FILES = { stage1: 'data/resources.json', stage2: 'data/resources_s23.json', stage3: 'data/resources_s23.json', stage4: 'data/resources_s4.json' };
const S = {
  stage: null, stages: [], stageMap: {}, stageSummaries: [], stageLoadPromises: {}, resourceLoadPromises: {}, resourceTablesLoaded: {},
  resources: null, samples: null, scopes: {}, legacyMap: {},
  homeStageId: 'stage1', catalogStageId: 'stage1', offlineStageId: 'stage1',
  view: 'home', backTarget: null, catalogPart: null, catalogFilter: 'all', catalogQuery: '',
  practice: { scopeId: null, items: [], idx: 0, isSpeed: false, diffFilter: 'all', direction: 'en2zh', more: false, hideText: false },
  ui: { size: 'normal', theme: 'light' },
};
function stageById(id) { return (id && S.stageMap[id]) || null; }
function homeStage() { return stageById(S.homeStageId || 'stage1') || stageById('stage1'); }
function stageSummaryById(id) { return (S.stageSummaries || []).find(x => x.stageId === id) || null; }
async function fetchJsonOnce(url, timeoutMs) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs || 25000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(url + ' http ' + r.status);
    return await r.json();
  } finally { clearTimeout(tm); }
}
async function loadJson(url, timeoutMs) {
  let err;
  for (let i = 0; i < 2; i++) {
    try { return await fetchJsonOnce(url, timeoutMs || 25000); }
    catch (e) { err = e; if (i === 0) await new Promise(r => setTimeout(r, 700)); }
  }
  throw err;
}
function ensureResourceTable(url) {
  if (S.resourceTablesLoaded[url]) return Promise.resolve();
  if (S.resourceLoadPromises[url]) return S.resourceLoadPromises[url];
  const p = loadJson(url).then(j => {
    if (!S.resources) S.resources = { schema: j.schema, resourceVersion: j.resourceVersion, voiceConfig: j.voiceConfig, resources: {} };
    if (!S.resources.resources) S.resources.resources = {};
    if (!S.resources.voiceConfig && j.voiceConfig) S.resources.voiceConfig = j.voiceConfig;
    Object.assign(S.resources.resources, j.resources || {});
    S.resourceTablesLoaded[url] = true;
  }).finally(() => { delete S.resourceLoadPromises[url]; });
  S.resourceLoadPromises[url] = p;
  return p;
}
function rebuildAllScope() {
  const out = [];
  S.stages.slice().sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId)).forEach(st => { radioWholeStageItems(st.stageId).forEach(it => out.push(it)); });
  S.scopes.all = out;
}
async function ensureStageLoaded(stageId) {
  if (S.stageMap[stageId]) return S.stageMap[stageId];
  if (S.stageLoadPromises[stageId]) return S.stageLoadPromises[stageId];
  const p = (async () => {
    const dataUrl = STAGE_DATA_FILES[stageId];
    if (!dataUrl) throw new Error('未知阶段 ' + stageId);
    const resFiles = stageId === 'stage1' ? ['data/resources.json']
      : (stageId === 'stage4' ? ['data/resources.json', 'data/resources_s23.json', 'data/resources_s4.json']
        : ['data/resources.json', 'data/resources_s23.json']);
    for (const rf of resFiles) await ensureResourceTable(rf);
    const st = await loadJson(dataUrl);
    S.stageMap[stageId] = st;
    S.stages = Object.keys(S.stageMap).map(id => S.stageMap[id]).sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId));
    const sc = CoreLogic.buildScopeLists(st, st.stageId === 'stage1' ? S.samples : null);
    Object.assign(S.scopes, sc);
    rebuildAllScope();
    if (stageId === S.homeStageId) S.stage = st;
    return st;
  })();
  S.stageLoadPromises[stageId] = p;
  try { return await p; } finally { delete S.stageLoadPromises[stageId]; }
}
async function ensureAllStagesLoaded() {
  const remain = STAGE_ORDER.filter(id => !S.stageMap[id]);
  for (const id of remain) await ensureStageLoaded(id);
  if (!S.scopes.all || !S.scopes.all.length) rebuildAllScope();
}
async function withLoadNotice(msg, fn) {
  toastBusy(msg);
  try { return await fn(); } finally { toastBusyEnd(); }
}
function stageNumOf(id) { const m = /stage(\d+)/.exec(id || ''); return m ? Number(m[1]) : 1; }
function stageIdOfNum(n) { return 'stage' + Number(n || 1); }
function scopeStageId(scopeId) { return CoreLogic.stageIdOfScope(scopeId); }
function scopeStage(scopeId) { return stageById(scopeStageId(scopeId) || S.homeStageId); }
function scopeLabelOf(scopeId) {
  const sid = CoreLogic.stageIdOfScope(scopeId);
  const st = sid ? stageById(sid) : homeStage();
  return CoreLogic.scopeLabel(scopeId, st ? st.parts : []);
}
function moduleScopeFor(stageId, mode) { return stageId === 'stage1' ? ('module' + mode) : (stageId + '-module' + mode); }
function partScopeFor(stageId, part, mode) {
  const base = stageId === 'stage1' ? ('part-' + part) : (stageId + '-part-' + part);
  return mode ? (base + '-' + mode) : base;
}
function scopeIsModule(scopeId) { return /^(?:stage[1-8]-)?module[AB]$/.test(scopeId || ''); }
function scopeIsPart(scopeId) { return /^(?:stage[1-8]-)?part-\d+/.test(scopeId || ''); }
function scopeStageLabel(scopeId) { const st = scopeStage(scopeId); return st ? st.stageName : ''; }
function radioPartKey(stageId, part) { return stageId + '-part' + String(part).padStart(2, '0'); }
async function computeOfflineStatusByMatch(voiceIds, stageId) {
  const vids = voiceIds || offlineVoiceIds();
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  const empty = { supported: false, error: '', voiceIds: vids, stageId: sid, parts: {}, all: { complete: false, have: 0, total: 0 } };
  if (!st || !offlineSupported()) return Object.assign({}, empty, { error: 'no-caches-api' });
  let cache;
  try {
    cache = await promiseWithTimeout(caches.open(AUDIO_CACHE), 30000, 'caches.open timeout');
    await promiseWithTimeout(cache.match(location.origin + '/__m1_probe__' ), 20000, 'cache.match probe timeout');
  } catch (e) { return Object.assign({}, empty, { error: (e && e.message) || String(e) }); }
  const origin = location.origin;
  async function matchNum(id) {
    const rp = resPath(id); if (!rp) return 0;
    try { const hit = await cache.match(origin + rp); return hit ? 1 : 0; } catch (e) { return 0; }
  }
  async function countIds(ids) {
    let have = 0;
    const B = 40;
    for (let i = 0; i < ids.length; i += B) {
      const chunk = ids.slice(i, i + B);
      const flags = await Promise.all(chunk.map(matchNum));
      for (const f of flags) have += f;
    }
    return have;
  }
  const parts = {};
  for (const p of (st.parts || [])) {
    const ids = partResourceIds(p.part, sid, vids);
    const have = await countIds(ids);
    parts[p.part] = { total: ids.length, have: have, complete: ids.length > 0 && have === ids.length };
  }
  const allIds = allStageResourceIds(sid);
  const allHave = await countIds(allIds);
  return { supported: true, voiceIds: vids, stageId: sid, parts: parts, all: { total: allIds.length, have: allHave, complete: allIds.length > 0 && allHave === allIds.length } };
}
function offlineStageStatus(stageId) {
  const id = stageId || S.homeStageId || 'stage1';
  if (OFFLINE.statusMap && OFFLINE.statusMap[id] && OFFLINE.statusMap[id].stageId === id) return OFFLINE.statusMap[id];
  if (OFFLINE.status && OFFLINE.status.stageId === id) return OFFLINE.status;
  return null;
}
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
function toastBusy(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(t._tm); t._tm = null;
}
function toastBusyEnd() {
  const t = $('#toast');
  if (!t._tm) t.hidden = true;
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
function itemAudioResId(it, lang) { return it ? (lang === 'zh' ? it.zhResId : it.audioResId) : null; }
function itemAudioFile(it, lang) { return resFile(itemAudioResId(it, lang)); }
function itemDuration(it) { const r = resourceFor(it.audioResId); const d = r && Number(r.duration); return isFinite(d) && d > 0 ? d : 0; }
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
function readSpeedDirection() { const v = readJsonLS('m1_test_speed_direction_v1', 'en2zh'); return v === 'zh2en' ? 'zh2en' : 'en2zh'; }
function saveSpeedDirection(v) { writeJsonLS('m1_test_speed_direction_v1', v === 'zh2en' ? 'zh2en' : 'en2zh'); }
function readLastScope() { const v = readJsonLS(LS_LAST_SCOPE, null); return (v && v.scopeId && S.scopes[v.scopeId]) ? v : null; }
function saveLastScope(scopeId, id) { writeJsonLS(LS_LAST_SCOPE, { scopeId, id, updatedAt: new Date().toISOString() }); }
function scopeIsSpeed(scopeId) { return /^(?:stage[1-8]-)?moduleA$/.test(scopeId || '') || /-A$/.test(scopeId || ''); }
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
  const base = scopeLabelOf(sc);
  if (scopeIsModule(sc)) {
    const st = scopeStage(sc);
    return item ? `${st ? st.stageName + ' · ' : ''}第${item.part}部分 · ${moduleLabel(item)}` : base;
  }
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
    const hs = homeStage();
    $('#appTitle').textContent = '英语学习';
    $('#appSub').textContent = (hs ? hs.stageName : '第一阶段') + ' · 仅美音 Emma';
    S.backTarget = null;
    renderHome();
    refreshOfflineStatus().catch(() => {});
  } else if (view === 'parts') {
    const hs = homeStage();
    $('#appTitle').textContent = '全部课程';
    $('#appSub').textContent = (hs ? hs.stageName : '第一阶段') + ' · ' + (hs ? hs.parts.length : 10) + ' 个部分';
    renderPartsList();
    refreshOfflineStatus().catch(() => {});
  } else if (view === 'catalog') {
    const cs = stageById(S.catalogStageId || S.homeStageId);
    $('#appTitle').textContent = '课程目录';
    $('#appSub').textContent = cs ? (cs.stageName + (S.catalogPart ? ` · 第${S.catalogPart}部分` : '')) : '课程目录';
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
    const part = S.backTarget.part, stageId = S.backTarget.stageId; S.backTarget = null; openCatalog(part, stageId); return;
  }
  if (S.view === 'catalog') { openParts(); return; }
  S.backTarget = null; setView('home');
}
function openParts() { stopAudio(); setView('parts'); }
async function openPractice(scopeId, startId, opts) {
  opts = opts || {};
  const needSid = scopeStageId(scopeId);
  if (needSid && !S.scopes[scopeId]) {
    try { await withLoadNotice('正在加载课程…', () => ensureStageLoaded(needSid)); }
    catch (e) { toast('加载失败：' + (e.message || e)); return; }
  }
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
async function updateVersionMeta() {
  const el = $('#appVersionMeta'); if (!el) return;
  let swLabel = '未启用';
  try {
    if ('caches' in window) {
      const keys = await promiseWithTimeout(caches.keys(), 4000, 'keys timeout');
      const shells = keys.filter(k => k.startsWith('m1-unified-test-shell-')).sort();
      swLabel = shells.length ? shells[shells.length - 1] : '尚未初始化';
    }
  } catch (e) { swLabel = '未知'; }
  el.textContent = `当前版本：${APP_VERSION} · SW 缓存：${swLabel}`;
}
function renderHome() {
  updateVersionMeta();
  const hs = homeStage();
  if (!hs) return;
  const st = hs.stats;
  const ca = $('#countA'), cb = $('#countB'), hc = $('#homeStageCount'), hn = $('#homeStageName');
  if (ca) ca.textContent = st.aOnly;
  if (cb) cb.textContent = st.bOnly;
  if (hc) hc.textContent = `共 ${st.total.toLocaleString()} 条`;
  if (hn) hn.textContent = hs.stageName;
  const ocl = $('#openCatalogLabel'); if (ocl) ocl.textContent = `${hs.stageName} · ${hs.parts.length} 个部分`;
  const ra = $('#resumeA'); if (ra) ra.textContent = resumeTextFor(moduleScopeFor(hs.stageId, 'A'));
  const rb = $('#resumeB'); if (rb) rb.textContent = resumeTextFor(moduleScopeFor(hs.stageId, 'B'));
  const hm = $('#homeCourseMeta');
  if (hm) hm.innerHTML = `速练 ${st.aOnly} 条 · 精练 ${st.bOnly} 条<br>课程版本 ${escapeHtml(hs.courseVersion)}（索引 v${escapeHtml(hs.indexVersion)}）`;
  const last = readLastScope();
  const scopeId = (last && last.scopeId) ? last.scopeId : moduleScopeFor(hs.stageId, 'B');
  const list = S.scopes[scopeId] || [];
  const pos = readPracticePos();
  const targetId = (last && last.id) || pos[scopeId];
  let idx = list.findIndex(x => x.id === targetId);
  const ctitle = $('#continueTitle'), csub = $('#continueSub'), cprog = $('#continueProgress');
  if (ctitle) ctitle.textContent = scopeIsSpeed(scopeId) ? '英语速练' : (scopeId === 'samples' ? '阶段 2/3 验收样本' : '英语精练');
  const curIt = idx >= 0 ? list[idx] : null;
  const scopeShow = curIt && scopeIsModule(scopeId)
    ? `${scopeStage(scopeId).stageName} · 第${curIt.part}部分 · ${curIt.partTitle || ''}`
    : scopeLabelOf(scopeId);
  if (csub) csub.textContent = idx >= 0 ? `${scopeShow} · 上次第 ${idx + 1} / ${list.length} 条` : `${scopeShow} · 尚未开始`;
  if (cprog) cprog.style.width = idx >= 0 && list.length ? `${((idx + 1) / list.length * 100).toFixed(1)}%` : '0%';
  const pb = $('#enterRadio'); // refresh quick pill not needed
  updateOfflineHomeUI();
}
function partOfflineInfo(part, stageId) {
  const sid = stageId || S.homeStageId || 'stage1';
  const s = offlineStageStatus(sid);
  if (!s) return { text: '检查中…', cls: '', complete: false, have: 0, total: 0, supported: undefined };
  if (!s.supported) return { text: '离线不可用', cls: 'warn', complete: false, have: 0, total: 0, supported: false };
  const p = s.parts && s.parts[part];
  if (!p) return { text: '离线未知', cls: '', complete: false, have: 0, total: 0, supported: true };
  const job = offlineJobForPart(part, sid);
  if (job) return { text: job.state === 'running' ? `下载中 ${job.progress || ''}` : '排队中', cls: 'warn', complete: false, have: p.have || 0, total: p.total || 0, supported: true };
  if (p.status === 'unknown') return { text: '状态待确认', cls: 'warn', complete: false, have: 0, total: p.total || 0, supported: true, unknown: true };
  if (p.complete) return { text: '已下载', cls: 'ok', complete: true, have: p.have, total: p.total, supported: true };
  return { text: p.have ? `部分 ${p.have}/${p.total}` : '未下载', cls: '', complete: false, have: p.have || 0, total: p.total || 0, supported: true };
}
let partsQuery = '';
function lastPracticePartNo() {
  const hs = homeStage(); const sid = hs ? hs.stageId : 'stage1';
  const last = readLastScope(); const pos = readPracticePos();
  const scopeId = last && last.scopeId;
  if (scopeId && S.scopes[scopeId] && CoreLogic.stageIdOfScope(scopeId) === sid) {
    const id = (last && last.id) || pos[scopeId];
    const it = S.scopes[scopeId].find(x => x.id === id);
    if (it) return it.part;
  }
  const scB = moduleScopeFor(sid, 'B'), scA = moduleScopeFor(sid, 'A');
  const it2 = (S.scopes[scB] || []).find(x => x.id === pos[scB]) || (S.scopes[scA] || []).find(x => x.id === pos[scA]);
  return it2 ? it2.part : null;
}
function renderPartsList() {
  const el = $('#partsList'); if (!el) return;
  const hs = homeStage(); if (!hs) return;
  const sid = hs.stageId, snum = stageNumOf(sid);
  const pc = $('#partsCount'); if (pc) pc.textContent = `共 ${hs.stats.total} 条`;
  const pst = $('#partsStageTitle'); if (pst) pst.textContent = `${hs.stageName} · ${hs.parts.length} 个部分`;
  const note = $('#partsOfflineNote'); if (note) note.textContent = offlineHomeSummaryText(sid);
  const dq = $('#downloadStageQuickBtn'); if (dq) dq.textContent = `⬇ 下载整个${hs.stageName}离线包`;
  const q = String(partsQuery || '').trim().toLowerCase();
  const m = /^(?:1-)?(\d+)$/.exec(q);
  const filterNo = m ? Number(m[1]) : null;
  const lastPart = lastPracticePartNo();
  const parts = hs.parts.filter(p => !q || p.title.toLowerCase().includes(q) || String(p.part) === q || (filterNo !== null && p.part === filterNo));
  if (!parts.length) { el.innerHTML = '<div class="note" style="padding:16px">没有匹配的部分；试试课程主题或编号，如 6。</div>'; return; }
  el.innerHTML = parts.map(p => {
    const off = partOfflineInfo(p.part, sid);
    const job = offlineJobForPart(p.part, sid);
    return `<div class="part-card${p.part === lastPart ? ' focus' : ''}" data-part="${p.part}">
      <div class="part-head">
        <button class="part-title" data-act="catalog" data-part="${p.part}" data-stage="${sid}">第${p.part}部分 · ${escapeHtml(p.title)}${p.part === lastPart ? ' <span class="part-badge ok" style="margin-left:6px">上次学习</span>' : ''}</button>
        <span class="part-badge ${off.cls}" data-part-badge="${p.part}">${escapeHtml(off.text)}</span>
      </div>
      <div class="part-counts">共 ${p.total} 条 · 速练 ${p.aOnly} 条 · 精练 ${p.bOnly} 条</div>
      <div class="part-actions">
        <button class="btn" data-act="practice-A" data-part="${p.part}" data-stage="${sid}"${p.aOnly ? '' : ' disabled'}>⚡ 速练 (${p.aOnly})</button>
        <button class="btn" data-act="practice-B" data-part="${p.part}" data-stage="${sid}"${p.bOnly ? '' : ' disabled'}>🎧 精练 (${p.bOnly})</button>
        <button class="btn" data-act="radio" data-part="${p.part}" data-stage="${sid}">🎧 随身听</button>
        <button class="btn" data-act="${off.supported === false ? 'unsupported' : (job ? 'queued' : (off.complete ? 'del-part' : 'dl-part'))}" data-part="${p.part}" data-stage="${sid}"${(job || off.supported === false || off.supported === undefined) ? ' disabled' : ''}>${off.supported === false ? '离线不可用' : (off.supported === undefined ? '检查中…' : (job ? '排队/下载中' : (off.complete ? '删除离线' : (off.unknown ? '检查/补全' : (off.have ? '补全离线' : '下载离线')))))}</button>
      </div>
    </div>`;
  }).join('');
}
function bindPartsEvents() {
  $('#partsList').addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, part = Number(b.dataset.part);
    const stageId = b.dataset.stage || S.homeStageId || 'stage1';
    if (act === 'catalog') openCatalog(part, stageId);
    else if (act === 'practice-A') { S.backTarget = null; openPractice(partScopeFor(stageId, part, 'A')); }
    else if (act === 'practice-B') { S.backTarget = null; openPractice(partScopeFor(stageId, part, 'B')); }
    else if (act === 'radio') openRadio(partScopeFor(stageId, part), { explicitPart: true });
    else if (act === 'dl-part') enqueuePart(part, stageId);
    else if (act === 'del-part') await deletePart(part, stageId);
  });
  const dq = $('#downloadStageQuickBtn');
  if (dq) dq.addEventListener('click', () => { const hs = homeStage(); enqueueAll(hs ? hs.stageId : 'stage1'); });
  const ps = $('#partsSearch');
  if (ps) ps.addEventListener('input', e => { partsQuery = e.target.value || ''; renderPartsList(); });
  const lb = $('#partsLocateBtn');
  if (lb) lb.addEventListener('click', () => {
    const n = lastPracticePartNo();
    if (!n) { toast('还没有上次学习位置'); return; }
    partsQuery = ''; if (ps) ps.value = ''; renderPartsList();
    const target = $(`#partsList .part-card[data-part="${n}"]`);
    if (target && target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    toast(`已定位到上次学习的第${n}部分`);
  });
  const jb = $('#partsJumpBtn');
  if (jb) jb.addEventListener('click', () => { partsQuery = ''; if (ps) ps.value = ''; renderPartsList(); window.scrollTo(0, 0); const m = $('.app-main'); if (m) m.scrollTop = 0; });
}

/* ---------- 课程目录 ---------- */
async function openCatalog(part, stageId) {
  const sid = stageId || S.homeStageId || 'stage1';
  if (!stageById(sid)) {
    try { await withLoadNotice('正在加载课程目录…', () => ensureStageLoaded(sid)); }
    catch (e) { toast('加载失败：' + (e.message || e)); return; }
  }
  stopAudio(); try { recAudio.pause(); } catch (e) {}
  S.catalogStageId = sid;
  S.catalogPart = part; S.catalogFilter = 'all'; S.catalogQuery = '';
  const si = $('#catalogSearch'); if (si) si.value = '';
  setView('catalog');
  renderCatalog();
}
function renderCatalog() {
  const part = S.catalogPart;
  const cs = stageById(S.catalogStageId || S.homeStageId);
  if (!cs) return;
  const p = cs.parts.find(x => x.part === part);
  const all = cs.items.filter(x => x.part === part);
  const list = CoreLogic.filterCatalog(all, { module: S.catalogFilter, query: S.catalogQuery });
  $('#catalogTitle').textContent = `第${part}部分 · ${p ? p.title : ''}`;
  const catSub = $('#appSub'); if (catSub) catSub.textContent = `${cs.stageName} · 第${part}部分`;
  $('#catalogCount').textContent = `${list.length} / ${all.length} 条`;
  $$('#catalogFilter .state').forEach(b => b.classList.toggle('on', b.dataset.mod === S.catalogFilter));
  const pa = S.scopes[partScopeFor(cs.stageId, part, 'A')] || [], pb = S.scopes[partScopeFor(cs.stageId, part, 'B')] || [];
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
        <button class="btn" data-act="play" data-res="${escapeHtml(itemAudioResId(it, 'en') || '')}">▶ 听美音</button>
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
  $('#catalogPracticeA').addEventListener('click', () => { if (S.catalogPart) { const sid = S.catalogStageId || S.homeStageId; S.backTarget = { view: 'catalog', part: S.catalogPart, stageId: sid }; openPractice(partScopeFor(sid, S.catalogPart, 'A')); } });
  $('#catalogPracticeB').addEventListener('click', () => { if (S.catalogPart) { const sid = S.catalogStageId || S.homeStageId; S.backTarget = { view: 'catalog', part: S.catalogPart, stageId: sid }; openPractice(partScopeFor(sid, S.catalogPart, 'B')); } });
  $('#catalogRadio').addEventListener('click', () => { if (S.catalogPart) openRadio(partScopeFor(S.catalogStageId || S.homeStageId, S.catalogPart), { explicitPart: true }); });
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
      const id = b.dataset.id; const sid = S.catalogStageId || S.homeStageId;
      S.backTarget = { view: 'catalog', part: S.catalogPart, stageId: sid };
      openPractice(partScopeFor(sid, S.catalogPart), id);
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
  if (sl) {
    const st = scopeStage(S.practice.scopeId);
    const baseLabel = scopeIsModule(S.practice.scopeId)
      ? `${st ? st.stageName + ' · ' : ''}第${item.part}部分 · ${item.partTitle || ''}`
      : scopeLabelOf(S.practice.scopeId);
    sl.textContent = baseLabel + (S.practice.diffFilter !== 'all' ? ` · ${S.practice.diffFilter === 'none' ? '未分级' : DIFF_LABEL[S.practice.diffFilter]}` : '') + (S.practice.isSpeed ? ` · ${S.practice.direction === 'zh2en' ? '听中想英' : '听英想中'}` : '');
  }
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
  $('#practiceCourseTrigger').addEventListener('click', openCourseSwitcher);
  $('#closeCourseSwitcher').addEventListener('click', () => { $('#courseSwitcher').hidden = true; });
  $('#courseSwitcher').addEventListener('click', e => { if (e.target.id === 'courseSwitcher') $('#courseSwitcher').hidden = true; });
  $('#switcherList').addEventListener('click', e => {
    const b = e.target.closest('[data-swpart]'); if (!b) return;
    switchPracticeToPart(Number(b.dataset.swpart), b.dataset.swstage || null);
  });
  document.addEventListener('click', e => {
    const sz = e.target.closest('[data-uisize]'); if (sz) { setUiSize(sz.dataset.uisize); return; }
    const th = e.target.closest('[data-uitheme]'); if (th) { setUiTheme(th.dataset.uitheme); return; }
  });
  window.addEventListener('resize', () => { fitSpeedWord(); });
}
async function openCourseSwitcher() {
  if (!S.practice.items.length) return;
  closeAllPanels();
  const listEl = $('#switcherList');
  if (listEl) listEl.innerHTML = '<div class="note" style="padding:14px">正在加载课程列表…</div>';
  $('#courseSwitcher').hidden = false;
  try { await withLoadNotice('正在加载课程列表…', ensureAllStagesLoaded); }
  catch (e) { if (listEl) listEl.innerHTML = '<div class="note bad" style="padding:14px">加载失败，请检查网络后重试</div>'; return; }
  const it = S.practice.items[S.practice.idx];
  const isPartScope = scopeIsPart(S.practice.scopeId || '');
  const note = $('#switcherScopeNote');
  if (note) note.textContent = (isPartScope ? '仅本部分范围' : '整阶段连续范围') + `（${S.practice.isSpeed ? '英语速练' : '英语精练'}）· 切换保持当前模式` + (isPartScope ? '与仅本部分范围' : '，不缩小整阶段范围') + '；可跨阶段切换';
  const mode = S.practice.isSpeed ? 'A' : 'B';
  const saved = readPracticePos();
  let html = '';
  S.stages.forEach(st => {
    const parts = (st.parts || []).slice().sort((a, b) => a.part - b.part);
    html += `<div class="note" style="margin:10px 2px 4px;font-weight:700">${escapeHtml(st.stageName)} · ${parts.length} 个部分</div>`;
    html += parts.map(p => {
      const cur = it && it.stageId === st.stageId && p.part === it.part;
      const scopeKey = partScopeFor(st.stageId, p.part, mode);
      const items = S.scopes[scopeKey] || [];
      const posId = saved[scopeKey];
      const pi = posId ? items.findIndex(x => x.id === posId) : -1;
      const cnt = S.practice.isSpeed ? p.aOnly : p.bOnly;
      return `<button class="switcher-row ${cur ? 'on' : ''}" data-swpart="${p.part}" data-swstage="${st.stageId}" ${cnt ? '' : 'disabled'}>
        <span class="sw-no">${String(p.part).padStart(2, '0')}</span>
        <span class="sw-body"><span class="sw-title">${escapeHtml(p.title)}</span><span class="sw-sub">${S.practice.isSpeed ? '速练' : '精练'} ${cnt} 条${pi >= 0 ? ` · 上次第 ${pi + 1} 条` : ''}</span></span>
        <span class="sw-arrow">${cur ? '✓' : '›'}</span></button>`;
    }).join('');
  });
  $('#switcherList').innerHTML = html;
  $('#courseSwitcher').hidden = false;
}
function switchPracticeToPart(partNo, targetStageId) {
  const isSpeed = S.practice.isSpeed;
  const mode = isSpeed ? 'A' : 'B';
  const curScope = S.practice.scopeId || '';
  const curStageId = scopeStageId(curScope) || S.homeStageId || 'stage1';
  const targetStage = targetStageId || curStageId;
  const pos = readPracticePos();
  const targetStageObj = stageById(targetStage);
  let targetScope = curScope, startId = null;
  const partKey = partScopeFor(targetStage, partNo, mode);
  if (scopeIsPart(curScope)) {
    targetScope = partKey;
    const list = S.scopes[targetScope] || [];
    if (!list.length) { toast('该部分暂无此类型内容'); return; }
    startId = pos[targetScope] || (list[0] && list[0].id);
  } else if (scopeIsModule(curScope)) {
    targetScope = moduleScopeFor(targetStage, mode);
    const items = S.scopes[targetScope] || [];
    const savedId = pos[partKey];
    if (savedId && items.some(x => x.id === savedId)) startId = savedId;
    else { const first = items.find(x => x.stageId === targetStage && x.part === partNo); if (!first) { toast('当前范围该部分没有可用内容'); return; } startId = first.id; }
  } else {
    targetScope = partKey;
    const list = S.scopes[targetScope] || [];
    if (!list.length) { toast('该部分暂无此类型内容'); return; }
    startId = pos[targetScope] || (list[0] && list[0].id);
  }
  $('#courseSwitcher').hidden = true;
  openPractice(targetScope, startId);
  toast(`已切换到${targetStageObj ? targetStageObj.stageName + ' ' : ''}第${partNo}部分（仍为${isSpeed ? '英语速练' : '英语精练'}）`);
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
  if (note) note.textContent = `当前范围：${scopeLabelOf(p.scopeId)} · 难度筛选：${p.diffFilter === 'all' ? '全部' : p.diffFilter === 'none' ? '未分级' : DIFF_LABEL[p.diffFilter]}。难度标记立即保存，不会打断当前播放或当前队列。`;
  const rateSel = $('#practiceRate'); if (rateSel) rateSel.value = String(getPracticeRate());
}

/* ---------- 记录 / 导出导入 / 旧记录迁移预览 ---------- */
async function buildBackup() {
  const records = await allRecords();
  const s1 = stageById('stage1');
  return CoreLogic.exportBackup(records, readPracticePos(), readRadioStates(), {
    appVersion: APP_VERSION, courseVersion: s1 ? s1.courseVersion : '', indexVersion: s1 ? s1.indexVersion : null,
    stages: ((S.stageSummaries && S.stageSummaries.length) ? S.stageSummaries : S.stages.map(st => ({ stageId: st.stageId, stageName: st.stageName, courseVersion: st.courseVersion, indexVersion: st.indexVersion, total: st.stats.total }))).map(x => ({ stageId: x.stageId, stageName: x.stageName, courseVersion: x.courseVersion, indexVersion: x.indexVersion, total: x.total })),
  });
}
async function collectDiagnostics() {
  const out = {};
  out.time = new Date().toISOString();
  out.appVersion = APP_VERSION;
  out.swController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  try { out.swShell = (await promiseWithTimeout(caches.keys(), 2000, 'keys timeout')).filter(k => k.startsWith('m1-unified-test-shell-')).sort().pop() || ''; } catch (e) { out.swShell = 'error:' + ((e && e.message) || e); }
  out.online = navigator.onLine;
  out.userAgent = navigator.userAgent;
  out.cachesApi = ('caches' in window);
  out.indexedDb = ('indexedDB' in window);
  out.offlineDbReady = OFFLINE.dbReady;
  out.offlineDbError = OFFLINE.dbError || '';
  out.offlineFresh = OFFLINE.fresh;
  out.offlinePartsTracked = Object.keys(OFFLINE.partsMap || {}).length;
  out.queue = OFFLINE.queue.map(x => ({ stageId: x.stageId || 1, part: x.part, state: x.state, done: x.done, total: x.total }));
  out.busy = OFFLINE.running;
  out.stageSummaries = (S.stageSummaries || []).map(x => ({ stageId: x.stageId, total: x.total, parts: x.parts }));
  out.offlineDbParts = Object.values(OFFLINE.partsMap || {}).reduce((a, x) => { a[x.stageId] = a[x.stageId] || { tracked: 0, complete: 0, partial: 0, empty: 0, unknown: 0, have: 0, total: 0 }; const s = a[x.stageId]; s.tracked++; s[x.status] = (s[x.status] || 0) + 1; s.have += Number(x.have || 0); s.total += Number(x.total || 0); return a; }, {});
  out.offlineStatusCurrent = OFFLINE.status ? { stageId: OFFLINE.status.stageId, supported: OFFLINE.status.supported, all: OFFLINE.status.all, hasUnknown: OFFLINE.status.hasUnknown, unknownParts: OFFLINE.status.unknownParts } : null;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await promiseWithTimeout(navigator.storage.estimate(), 4000, 'estimate timeout');
      out.storage = { usage: e.usage, quota: e.quota, usageMB: e.usage ? +(e.usage / 1048576).toFixed(2) : null, quotaMB: e.quota ? +(e.quota / 1048576).toFixed(2) : null };
    }
  } catch (e) { out.storageError = (e && e.message) || String(e); }
  try { out.persisted = navigator.storage && navigator.storage.persisted ? await promiseWithTimeout(navigator.storage.persisted(), 2000, 'persist timeout') : null; } catch (e) {}
  out.records = Object.keys(RECORDS_MAP).length;
  out.errors = M1_ERRORS.slice(-10);
  return out;
}
async function openDiag() {
  const el = $('#diagPanel'); if (!el) return;
  closeAllPanels(); el.hidden = false;
  const pre = $('#diagText'); if (pre) pre.textContent = '正在收集诊断信息…';
  try { const d = await collectDiagnostics(); if (pre) pre.textContent = JSON.stringify(d, null, 2); }
  catch (e) { if (pre) pre.textContent = '诊断失败：' + ((e && e.message) || e); }
}
function bindDiagEvents() {
  const b = $('#diagBtn'); if (b) b.addEventListener('click', openDiag);
  const c = $('#closeDiag'); if (c) c.addEventListener('click', () => { $('#diagPanel').hidden = true; });
  const dp = $('#diagPanel'); if (dp) dp.addEventListener('click', e => { if (e.target.id === 'diagPanel') dp.hidden = true; });
  const cp = $('#diagCopyBtn'); if (cp) cp.addEventListener('click', async () => {
    const txt = ($('#diagText') && $('#diagText').textContent) || '';
    try { await navigator.clipboard.writeText(txt); toast('诊断信息已复制'); }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast('诊断信息已复制'); } catch (e2) { toast('复制失败，请长按选择文本'); }
      ta.remove();
    }
  });
  const rf = $('#diagRefreshBtn'); if (rf) rf.addEventListener('click', openDiag);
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

/* ---------- 随身听 V3（顺序/单句/本部分循环；每部分先速练词/短语后精练句；全局独立断点） ---------- */
const radioAudio = new Audio();
preservePitch(radioAudio);
const RADIO_RATES = [0.7, 0.8, 0.9, 1, 1.1, 1.2];
const RADIO_PAUSES = [0, 0.5, 1, 2, 3, 4];
const RADIO_MODE_NAMES = { pure_en: '纯英文', en_pause_en: '英停英', en_zh_en: '英中英', zh_pause_en: '中停英' };
const RADIO_METHOD_NAMES = { sequential: '顺序播放', single: '单句循环', part_loop: '本部分循环' };
const RADIO_DIFF_LABEL = { all: '全部', none: '未分级', easy: '简单', normal: '一般', hard: '困难' };
const R = {
  scopeId: 'stage1', diffFilter: 'all', allItems: [], items: [], idx: 0,
  playing: false, status: 'idle', sessionStarted: false, showResume: false, emptyPrompt: false,
  method: 'sequential', mode: 'en_pause_en', rate: 1, pause: 0, enTimes: 2, enPauseTimes: 2,
  showEn: true, showZh: true, immersive: false,
  token: 0, timer: null, resolveWait: null, resolvePlay: null, wake: null,
};
function readRadioStates() { const v = readJsonLS(LS_RADIO_STATES, {}); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; }
function writeRadioStates(m) { writeJsonLS(LS_RADIO_STATES, m); }
function radioOrderedPartItems(stage, partNo) {
  const st = stage && stage.items ? stage : stageById('stage1');
  const list = (st ? st.items : []).filter(it => it.part === partNo)
    .slice().sort((a, b) => ((a.order || 0) - (b.order || 0)) || String(a.id).localeCompare(String(b.id)));
  const a = list.filter(it => it.module === 'A' || it.module === 'AB');
  const b = list.filter(it => it.module === 'B' || it.module === 'AB');
  return a.concat(b);
}
function radioWholeStageItems(stageId) {
  const st = stageById(stageId); const out = [];
  if (!st) return out;
  (st.parts || []).slice().sort((a, b) => a.part - b.part).forEach(p => { radioOrderedPartItems(st, p.part).forEach(it => out.push(it)); });
  return out;
}
function buildRadioBaseItems(scopeId) {
  if (!S.stages.length) return [];
  if (scopeId === 'all') {
    const out = [];
    S.stages.slice().sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId)).forEach(st => { radioWholeStageItems(st.stageId).forEach(it => out.push(it)); });
    return out;
  }
  if (/^stage[1-8]$/.test(scopeId || '')) return radioWholeStageItems(scopeId);
  const pm = /^(?:stage[1-8]-)?part-(\d+)$/.exec(scopeId || '');
  if (pm) return radioOrderedPartItems(scopeStage(scopeId), Number(pm[1]));
  return (S.scopes[scopeId] || []).slice();
}
function radioMatches(it) {
  if (!it) return false;
  if (R.diffFilter === 'all') return true;
  const d = difficultyOf(it.id);
  if (R.diffFilter === 'none') return !d;
  return d === R.diffFilter;
}
function radioCurrentItem() { return R.items[R.idx] || null; }
function radioScopeIds() {
  const out = ['all'];
  S.stages.slice().sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId)).forEach(st => out.push(st.stageId));
  S.stages.forEach(st => ['A', 'B'].forEach(m => { const k = moduleScopeFor(st.stageId, m); if (S.scopes[k]) out.push(k); }));
  S.stages.forEach(st => (st.parts || []).slice().sort((a, b) => a.part - b.part).forEach(p => out.push(partScopeFor(st.stageId, p.part))));
  out.push('samples');
  return out;
}
function radioPopulateScopes() {
  const sel = $('#radioScope'); if (!sel) return;
  const sums = (S.stageSummaries && S.stageSummaries.length) ? S.stageSummaries.slice() : S.stages.map(st => ({ stageId: st.stageId, stageName: st.stageName, total: st.stats.total }));
  sums.sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId));
  const opts = [];
  const allLoaded = STAGE_ORDER.every(id => !!stageById(id));
  const allCount = (allLoaded && S.scopes.all) ? S.scopes.all.length : sums.reduce((a, x) => a + Number(x.total || 0), 0);
  opts.push({ id: 'all', label: `全部阶段 (${allCount})` });
  sums.forEach(sm => {
    const st = stageById(sm.stageId);
    const n = st && S.scopes[st.stageId] ? S.scopes[st.stageId].length : Number(sm.total || 0);
    opts.push({ id: sm.stageId, label: `整个${sm.stageName} (${n})` });
  });
  S.stages.slice().sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId)).forEach(st => {
    ['A', 'B'].forEach(m => { const k = moduleScopeFor(st.stageId, m); if (S.scopes[k]) opts.push({ id: k, label: scopeLabelOf(k) + ` (${S.scopes[k].length})` }); });
    (st.parts || []).slice().sort((a, b) => a.part - b.part).forEach(pr => { const k = partScopeFor(st.stageId, pr.part); opts.push({ id: k, label: scopeLabelOf(k) + ` (${(S.scopes[k] || []).length})` }); });
  });
  if (S.scopes.samples) opts.push({ id: 'samples', label: `阶段 2/3 验收样本 (${S.scopes.samples.length})` });
  sel.innerHTML = opts.map(o => `<option value="${o.id}">${escapeHtml(o.label)}</option>`).join('');
}
function radioApplyPrefs(p) {
  const q = p || {};
  if (RADIO_METHOD_NAMES[q.method]) R.method = q.method;
  if (RADIO_MODE_NAMES[q.mode]) R.mode = q.mode;
  if (RADIO_RATES.indexOf(Number(q.rate)) >= 0) R.rate = Number(q.rate);
  if (RADIO_PAUSES.indexOf(Number(q.pause)) >= 0) R.pause = Number(q.pause);
  if ([1, 2].indexOf(Number(q.enTimes)) >= 0) R.enTimes = Number(q.enTimes);
  if ([1, 2, 3].indexOf(Number(q.enPauseTimes)) >= 0) R.enPauseTimes = Number(q.enPauseTimes);
  if (typeof q.showEn === 'boolean') R.showEn = q.showEn;
  if (typeof q.showZh === 'boolean') R.showZh = q.showZh;
  if (['all','none','easy','normal','hard'].indexOf(q.diffFilter) >= 0 && !q._fromState) R.diffFilter = q.diffFilter;
}
function radioLoadPrefs() {
  const v3 = readJsonLS(LS_RADIO_PREFS, null);
  if (v3 && v3.v === 3) { radioApplyPrefs(v3); return; }
  if (v3 && typeof v3 === 'object') {
    // 迁移旧 2.0 偏好：丢弃 5 句分组字段
    const method = v3.unit === 'one' ? 'single' : (v3.unit === 'five' ? 'part_loop' : 'sequential');
    radioApplyPrefs({
      method, mode: v3.mode, rate: v3.rate, pause: v3.pause, enTimes: v3.enTimes, enPauseTimes: v3.enPauseTimes,
      showEn: v3.showEn, showZh: v3.showZh, diffFilter: v3.diffFilter,
    });
  }
}
function radioSavePrefs() {
  writeJsonLS(LS_RADIO_PREFS, {
    v: 3, method: R.method, mode: R.mode, rate: R.rate, pause: R.pause, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
    showEn: R.showEn, showZh: R.showZh, diffFilter: R.diffFilter,
  });
}
function currentRadioSavedState() {
  const all = readRadioStates();
  if (all.__v3_global__ && all.__v3_global__.v === 3) return all.__v3_global__;
  // 从旧 2.0 每范围断点中取最近更新的一条迁移为全局断点（只读旧数据）
  let best = null;
  Object.keys(all).forEach(k => {
    if (k === '__v3_global__') return;
    const s = all[k]; if (!s || !s.id) return;
    if (!best || String(s.updatedAt || '') > String(best.updatedAt || '')) best = s;
  });
  if (!best) return null;
  const unit = best.unit || 'seq';
  return {
    v: 3, scopeId: best.scopeId || 'stage1', diffFilter: best.diffFilter || 'all', itemId: best.id,
    method: unit === 'one' ? 'single' : (unit === 'five' ? 'part_loop' : 'sequential'),
    mode: best.mode || 'en_pause_en', rate: best.rate || 1, pause: best.pause || 0,
    enTimes: best.enTimes || 2, enPauseTimes: best.enPauseTimes || 2,
    showEn: best.showEn !== false, showZh: best.showZh !== false,
    status: best.status === 'playing' ? 'paused' : (best.status || 'paused'), updatedAt: best.updatedAt || '',
  };
}
function radioSaveGlobal(status) {
  const it = radioCurrentItem();
  if (!it || !R.sessionStarted) return;
  const all = readRadioStates();
  all.__v3_global__ = {
    v: 3, scopeId: R.scopeId, diffFilter: R.diffFilter, itemId: it.id, method: R.method, mode: R.mode,
    rate: R.rate, pause: R.pause, enTimes: R.enTimes, enPauseTimes: R.enPauseTimes,
    showEn: R.showEn, showZh: R.showZh, status: status || R.status || 'paused', updatedAt: new Date().toISOString(),
  };
  writeRadioStates(all);
}
function radioPartItemsForCurrent() {
  const cur = radioCurrentItem(); if (!cur) return [];
  const idxs = [];
  R.items.forEach((it, i) => { if (it.stageId === cur.stageId && it.part === cur.part) idxs.push(i); });
  return idxs;
}
function radioNormalizeAfterFilter(preferPartOf) {
  const cur = radioCurrentItem();
  const preferItem = cur || preferPartOf || null;
  const curAllIdx = preferItem ? R.allItems.findIndex(x => x.id === preferItem.id) : -1;
  R.items = R.allItems.filter(radioMatches);
  R.emptyPrompt = false;
  if (!R.items.length) { R.idx = 0; R.emptyPrompt = true; return false; }
  if (R.method === 'part_loop' && preferItem) {
    const inPart = R.items.filter(x => x.stageId === preferItem.stageId && x.part === preferItem.part);
    if (!inPart.length) { R.idx = 0; R.emptyPrompt = true; return false; }
    const same = R.items.findIndex(x => x.id === preferItem.id);
    if (same >= 0) { R.idx = same; return true; }
    R.idx = R.items.findIndex(x => x.id === inPart[0].id);
    return true;
  }
  let pickId = null;
  if (curAllIdx >= 0) {
    for (let k = curAllIdx; k < R.allItems.length; k++) { if (radioMatches(R.allItems[k])) { pickId = R.allItems[k].id; break; } }
    if (!pickId) {
      for (let k = curAllIdx - 1; k >= 0; k--) { if (radioMatches(R.allItems[k])) { pickId = R.allItems[k].id; break; } }
    }
  }
  if (!pickId) pickId = R.items[0].id;
  R.idx = Math.max(0, R.items.findIndex(x => x.id === pickId));
  return true;
}
function loadRadioScope(scopeId, diffFilter, opts) {
  opts = opts || {};
  if (!scopeId || !S.scopes[scopeId]) scopeId = S.scopes['all'] ? 'all' : 'stage1';
  if (opts.diffFilter !== undefined) R.diffFilter = opts.diffFilter;
  else if (diffFilter !== undefined) R.diffFilter = diffFilter;
  R.scopeId = scopeId;
  R.allItems = buildRadioBaseItems(scopeId);
  R.items = R.allItems.filter(radioMatches);
  R.emptyPrompt = false; R.showResume = false;
  const targetId = opts.itemId || null;
  if (!R.items.length) {
    R.idx = 0; R.emptyPrompt = true;
  } else if (targetId) {
    const found = R.items.findIndex(x => x.id === targetId);
    if (found >= 0) R.idx = found;
    else {
      const allIdx = R.allItems.findIndex(x => x.id === targetId);
      let pick = null;
      for (let k = Math.max(0, allIdx); k < R.allItems.length; k++) { if (radioMatches(R.allItems[k])) { pick = R.allItems[k].id; break; } }
      R.idx = pick ? Math.max(0, R.items.findIndex(x => x.id === pick)) : 0;
      if (R.method === 'part_loop' && allIdx >= 0) {
        const base = R.allItems[allIdx];
        const inPart = R.items.filter(x => x.stageId === base.stageId && x.part === base.part);
        if (!inPart.length) { R.emptyPrompt = true; R.idx = 0; }
        else R.idx = R.items.findIndex(x => x.id === inPart[0].id);
      }
    }
  } else {
    R.idx = 0;
  }
  if (R.method === 'part_loop' && R.items.length && !R.emptyPrompt) {
    // 若当前起点属于某部分则保留；无需特殊处理
  }
}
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
    radioAudio.onended = () => { const f = R.resolvePlay; R.resolvePlay = null; if (f) f(); };
    radioAudio.onerror = () => { const f = R.resolvePlay; R.resolvePlay = null; if (f) f(); };
    const p = radioAudio.play(); if (p && p.catch) p.catch(() => { const f = R.resolvePlay; R.resolvePlay = null; if (f) f(); });
  });
}
function radioWait(ms) {
  if (!ms) return Promise.resolve();
  return new Promise(res => { R.resolveWait = res; R.timer = setTimeout(() => { R.resolveWait = null; R.timer = null; res(); }, ms); });
}
function radioTrainingMs() { return Math.max(0, Number(R.pause) || 0) * 1000; }
async function radioLoop() {
  const token = R.token;
  while (R.playing && token === R.token) {
    const it = radioCurrentItem();
    if (!it) { radioFinishEnd(); return; }
    R.status = 'playing'; radioRender(); radioSaveGlobal('playing');
    const en = itemAudioFile(it, 'en'), zh = itemAudioFile(it, 'zh');
    const tp = radioTrainingMs();
    if (R.mode === 'pure_en') {
      await radioPlaySrc(en); if (token !== R.token) return;
    } else if (R.mode === 'en_pause_en') {
      const times = Math.max(1, R.enPauseTimes || 1);
      for (let k = 0; k < times; k++) {
        await radioPlaySrc(en); if (token !== R.token) return;
        if (k < times - 1) { await radioWait(tp); if (token !== R.token) return; }
      }
    } else if (R.mode === 'en_zh_en') {
      await radioPlaySrc(en); if (token !== R.token) return;
      await radioWait(250); if (token !== R.token) return;
      await radioPlaySrc(zh); if (token !== R.token) return;
      if (R.enTimes >= 2) {
        await radioWait(250); if (token !== R.token) return;
        await radioPlaySrc(en); if (token !== R.token) return;
      }
    } else {
      await radioPlaySrc(zh); if (token !== R.token) return;
      await radioWait(tp); if (token !== R.token) return;
      await radioPlaySrc(en); if (token !== R.token) return;
    }
    if (token !== R.token) return;
    if (R.method === 'single') {
      // 单句循环：继续重复当前句
      continue;
    }
    const ni = radioNextIndex(1);
    if (ni == null) { radioFinishEnd(); return; }
    R.idx = ni;
  }
}
function radioNextIndex(dir) {
  if (!R.items.length) return null;
  if (R.method === 'part_loop') {
    const idxs = radioPartItemsForCurrent();
    if (!idxs.length) return null;
    let pos = idxs.indexOf(R.idx); if (pos < 0) pos = 0;
    return idxs[(pos + dir + idxs.length) % idxs.length];
  }
  if (R.method === 'single') {
    const n = R.items.length;
    return ((R.idx + dir) % n + n) % n;
  }
  const ni = R.idx + dir;
  if (ni < 0 || ni >= R.items.length) return null;
  return ni;
}
function finishRadio(status) { R.sessionStarted = false; radioStop(); radioSaveGlobal(status); radioRender(); }
function radioFinishEnd() {
  R.playing = false; R.status = 'ended'; radioStop();
  radioSaveGlobal('ended'); radioRender();
  toast('已播到最后一课');
}
function radioStart() {
  if (R.playing || !R.items.length) return;
  if (R.emptyPrompt) { toast('当前部分没有符合筛选条件的内容'); return; }
  stopAudio();
  R.showResume = false;
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  R.playing = true; R.status = 'playing'; R.sessionStarted = true; R.token++;
  setPlayButtonIcon($('#radioToggle'), true);
  if (navigator.wakeLock) { try { navigator.wakeLock.request('screen').then(w => { R.wake = w; }).catch(() => {}); } catch (e) {} }
  radioSaveGlobal('playing');
  radioRender();
  radioLoop();
}
function radioToggle() {
  if (R.playing) { radioStop(); R.status = 'paused'; if (R.sessionStarted) radioSaveGlobal('paused'); }
  else radioStart();
  radioRender();
}
function radioMoveSentence(d) {
  if (R.emptyPrompt) return;
  if (!R.items.length) return;
  const ni = radioNextIndex(d);
  if (ni == null) return;
  radioStop();
  R.idx = ni;
  R.showResume = false;
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  radioStart();
  radioRender();
}
function radioShowResume() {
  const box = $('#resumeBox'); if (!box) return;
  const s = currentRadioSavedState();
  if (!s || R.playing || R.showResume === false) { box.hidden = true; return; }
  const base = buildRadioBaseItems(s.scopeId || 'stage1');
  let total = base.length, idx = -1;
  const target = base.findIndex(x => x.id === s.itemId);
  if (target >= 0) {
    if (s.diffFilter && s.diffFilter !== 'all') {
      const filt = base.filter(x => { const d = difficultyOf(x.id); return s.diffFilter === 'none' ? !d : d === s.diffFilter; });
      idx = filt.findIndex(x => x.id === s.itemId); total = filt.length;
    } else idx = target;
  }
  const baseItem = base[target >= 0 ? target : 0] || null;
  const part = baseItem ? baseItem.part : null;
  const bStage = baseItem ? stageById(baseItem.stageId) : null;
  const pTitle = part && bStage ? ((bStage.parts.find(p => p.part === part) || {}).title || '') : '';
  const txt = $('#resumeText');
  const scopeSaved = s.scopeId && S.scopes[s.scopeId] ? s.scopeId : (S.scopes['all'] ? 'all' : 'stage1');
  txt.textContent = `上次：${scopeLabelOf(scopeSaved)}${part ? ' · ' + (bStage ? bStage.stageName + ' ' : '') + '第' + part + '部分' + (pTitle ? ' · ' + pTitle : '') : ''} · 第 ${Math.max(1, idx + 1)} / ${Math.max(1, total)} 条 · ${RADIO_METHOD_NAMES[s.method] || '顺序播放'} · ${RADIO_MODE_NAMES[s.mode] || s.mode} · ${Number(s.rate || 1).toFixed(1)}×${s.status === 'ended' ? ' · 已播完最后一课' : ''}`;
  const btn = $('#resumeBtn'); btn.hidden = false; btn.textContent = s.status === 'ended' ? '↻ 从头开始' : '▶ 继续上次';
  box.hidden = false;
}
function renderRadioDifficulty() {
  const el = $('#radioDifficulty'); if (!el) return;
  const it = radioCurrentItem(); if (!it || R.emptyPrompt) { el.innerHTML = ''; return; }
  const d = difficultyOf(it.id);
  const items = [['easy','简单'],['normal','一般'],['hard','困难']];
  el.innerHTML = items.map(([k,label]) => `<button class="diff-btn ${k}${d === k ? ' active' : ''}" data-rdiff="${k}" title="再次点击恢复未分级"><i></i><span>${label}</span>${d === k ? '<svg class="diff-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.3 4.3L19 6.8"/></svg>' : ''}</button>`).join('');
}
function syncRadioDifficulty() { renderRadioDifficulty(); }
function renderRadioSettings() {
  const setSel = (sel, val) => { const el = $(sel); if (el) el.value = String(val); };
  setSel('#radioScope', R.scopeId); setSel('#radioDiffFilter', R.diffFilter);
  setSel('#radioRate', String(R.rate)); setSel('#radioPause', String(R.pause));
  setSel('#radioEnTimes', String(R.enTimes)); setSel('#radioEnPauseTimes', String(R.enPauseTimes));
  $$('#radioModes .state').forEach(b => b.classList.toggle('on', b.dataset.rm === R.mode));
  $$('#radioMethods .state').forEach(b => b.classList.toggle('on', b.dataset.method === R.method));
  const epw = $('#radioEnPauseWrap'); if (epw) epw.hidden = R.mode !== 'en_pause_en';
  const etw = $('#radioEnTimesWrap'); if (etw) etw.hidden = R.mode !== 'en_zh_en';
  const pr = $('#radioPauseRow'); if (pr) pr.hidden = R.mode === 'pure_en';
  const mn = $('#radioMethodNote');
  if (mn) mn.textContent = R.method === 'sequential' ? '顺序播放：每部分先速练词/短语、后精练句子；跨部分一直播到最后已收录阶段的最后一条后停止。' : R.method === 'part_loop' ? '本部分循环：只在当前部分内循环；无符合筛选内容时提示，不擅自跳其他部分。' : '单句循环：反复播放当前一句。';
  const imb = $('#radioImmersiveBtn'); if (imb) imb.textContent = R.immersive ? '退出沉浸' : '开启';
}
function radioRender() {
  const it = radioCurrentItem();
  const total = R.items.length;
  const rtEl = $('#radioText');
  if (rtEl) rtEl.classList.remove('long', 'xlong');
  radioRenderImmersion();
  const rStage = it ? stageById(it.stageId) : null;
  $('#radioScopeLabel').textContent = it ? `${rStage ? rStage.stageName : ''} · 第${it.part}部分` : scopeLabelOf(R.scopeId);
  $('#radioIdx').textContent = R.emptyPrompt ? '0 / 0' : `${total ? R.idx + 1 : 0} / ${total}`;
  const pf = $('#radioProgressFill'); if (pf) pf.style.width = `${total && !R.emptyPrompt ? ((R.idx + 1) / total * 100).toFixed(1) : 0}%`;
  const eb = $('#radioEmptyBox'); if (eb) eb.hidden = !R.emptyPrompt;
  if (R.emptyPrompt) {
    $('#radioText').textContent = ''; $('#radioZh').textContent = '';
    const et = $('#radioEmptyText'); if (et) et.textContent = R.method === 'part_loop' ? '当前部分没有符合筛选条件的内容' : '当前范围没有符合筛选条件的内容';
  } else {
    const title = it ? (((stageById(it.stageId) || {}).parts || []).find(p => p.part === it.part) || {}).title || '' : '';
    $('#radioText').textContent = it ? it.text : '';
    $('#radioZh').textContent = it ? (it.zh || '') : '';
    if (it) {
      const raw = String(it.text || '').trim();
      const words = raw.split(/\s+/).filter(Boolean).length;
      if (raw.length >= 110 || words >= 18) $('#radioText').classList.add('xlong');
      else if (raw.length >= 55 || words >= 9) $('#radioText').classList.add('long');
    }
    $('#radioText').classList.toggle('hidden-text', !R.showEn);
    $('#radioZh').classList.toggle('hidden-text', !R.showZh);
    if (it) $('#radioScopeLabel').textContent = `${it.stageName || (rStage ? rStage.stageName : '')} · 第${it.part}部分${title ? ' · ' + title : ''}`;
  }
  const modeLabel = R.mode === 'pure_en' ? '纯英文'
    : R.mode === 'en_zh_en' ? `英中英(英${R.enTimes}遍)` : R.mode === 'en_pause_en' ? `英停英(英${R.enPauseTimes}遍)` : '中停英';
  const meta = [RADIO_METHOD_NAMES[R.method] || R.method, modeLabel, `${Number(R.rate).toFixed(1)}×`, `英文 Emma`];
  if (R.mode !== 'pure_en') meta.push(`训练停顿 ${R.pause}秒`);
  if (R.diffFilter !== 'all') meta.push(`难度：${RADIO_DIFF_LABEL[R.diffFilter] || R.diffFilter}`);
  if (R.status === 'ended') meta.push('已播到最后一课');
  if (R.status === 'paused') meta.push('已暂停');
  $('#radioMeta').textContent = meta.join(' · ');
  const ml = $('#radioMethodLabel'); if (ml) ml.textContent = RADIO_METHOD_NAMES[R.method] || R.method;
  const pl = $('#radioPlayModeLabel'); if (pl) pl.textContent = RADIO_MODE_NAMES[R.mode] || R.mode;
  const enT = $('#radioEnToggle'), zhT = $('#radioZhToggle');
  if (enT) enT.classList.toggle('on', R.showEn);
  if (zhT) zhT.classList.toggle('on', R.showZh);
  setPlayButtonIcon($('#radioToggle'), !!R.playing);
  renderRadioDifficulty();
  renderRadioSettings();
  const rb = $('#resumeBox');
  if (rb && R.playing) rb.hidden = true;
  if (!R.playing && R.showResume) radioShowResume();
  if (!R.playing && !R.showResume && rb) rb.hidden = true;
  warmRadioNear();
  if (viewIsRadio()) { /* noop */ }
}
function viewIsRadio() { return !$('#radioPanel').hidden; }
function radioRenderImmersion() {
  const panel = $('#radioPanel'); if (!panel) return;
  panel.classList.toggle('immersive', !!R.immersive);
  const im = $('#radioImmersiveMeta'); if (im) im.hidden = !R.immersive;
  if (im && R.immersive) {
    const it = radioCurrentItem();
    im.innerHTML = `<span>${R.emptyPrompt ? '0 / 0' : `${R.idx + 1} / ${R.items.length}`}</span><span>${escapeHtml(RADIO_METHOD_NAMES[R.method] || '')} · ${escapeHtml(RADIO_MODE_NAMES[R.mode] || '')} · ${Number(R.rate).toFixed(1)}× · 英文 Emma</span>`;
  }
}
function warmRadioNear() {
  const it = radioCurrentItem(); if (!it) return;
  [R.idx - 1, R.idx, R.idx + 1].forEach(k => { if (k >= 0 && k < R.items.length) { const x = R.items[k]; enqueueBlob(itemAudioFile(x, 'en')); enqueueBlob(itemAudioFile(x, 'zh')); } });
}
function radioApplyState(s, opts) {
  opts = opts || {};
  if (!s) return;
  radioApplyPrefs(Object.assign({}, s, { _fromState: true }));
  R.scopeId = s.scopeId && S.scopes[s.scopeId] ? s.scopeId : (S.scopes['all'] ? 'all' : 'stage1');
  R.diffFilter = ['all','none','easy','normal','hard'].indexOf(s.diffFilter) >= 0 ? s.diffFilter : 'all';
  R.allItems = buildRadioBaseItems(R.scopeId);
  R.items = R.allItems.filter(radioMatches);
  let idx = s.itemId ? R.items.findIndex(x => x.id === s.itemId) : (Number(s.idx) || 0);
  if (idx < 0) {
    if (opts.resetPosition) idx = 0;
    else {
      const baseIdx = s.itemId ? R.allItems.findIndex(x => x.id === s.itemId) : -1;
      let pick = null;
      for (let k = Math.max(0, baseIdx); k < R.allItems.length; k++) { if (radioMatches(R.allItems[k])) { pick = R.allItems[k].id; break; } }
      idx = pick ? R.items.findIndex(x => x.id === pick) : 0;
    }
  }
  if (opts.resetPosition) idx = 0;
  R.idx = Math.max(0, idx);
  R.emptyPrompt = !R.items.length;
  if (R.method === 'part_loop' && !R.emptyPrompt && s.itemId) {
    const base = R.allItems.find(x => x.id === s.itemId);
    if (base && !R.items.some(x => x.part === base.part && x.stageId === base.stageId)) { R.emptyPrompt = true; R.idx = 0; }
  }
}
function radioSelectPart(scopeId) { loadRadioScope(scopeId, R.diffFilter, {}); radioRender(); }
async function openRadio(scopeId, opts) {
  opts = opts || {};
  scopeId = scopeId || S.homeStageId || 'stage1';
  const needStages = [];
  if (scopeId === 'all') STAGE_ORDER.forEach(id => needStages.push(id));
  else { const sid0 = scopeStageId(scopeId); if (sid0) needStages.push(sid0); }
  try {
    await withLoadNotice('正在加载随身听内容…', async () => {
      for (const id of needStages) { if (!stageById(id)) await ensureStageLoaded(id); }
      if (scopeId === 'all') rebuildAllScope();
    });
  } catch (e) { toast('加载失败：' + (e.message || e)); return; }
  radioPopulateScopes();
  if (!S.scopes[scopeId]) scopeId = S.scopes[S.homeStageId] ? S.homeStageId : 'stage1';
  if (!S.scopes[scopeId]) { toast('这个范围暂无课程'); return; }
  stopPreview(); stopAudio(); try { recAudio.pause(); } catch (e) {}
  if (recorder && recorder.state === 'recording') stopRec();
  R.immersive = false; R.playing = false; R.status = 'idle'; R.sessionStarted = false; R.showResume = false; R.emptyPrompt = false;
  try { radioAudio.pause(); } catch (e) {}
  radioStop();
  const rp = $('#radioPanel'); rp.classList.remove('immersive'); rp.hidden = false;
  $('#radioSettingsPanel').hidden = true;
  const screen = $('#screen'); if (screen) screen.dataset.page = 'radio';
  radioLoadPrefs();
  const gs = currentRadioSavedState();
  const allowResume = (scopeId === 'all' || /^stage[1-8]$/.test(scopeId || '')) && !opts.explicitPart && !opts.noResume;
  let gsUsable = false;
  if (allowResume && gs) {
    if (gs.scopeId === 'all') gsUsable = STAGE_ORDER.every(id => !!stageById(id));
    else if (gs.scopeId === 'samples') gsUsable = true;
    else { const gsid = scopeStageId(gs.scopeId); gsUsable = !!(gsid && stageById(gsid)); }
  }
  if (allowResume && gs && gsUsable) {
    radioApplyPrefs(Object.assign({}, gs, { _fromState: true }));
    R.scopeId = gs.scopeId && S.scopes[gs.scopeId] ? gs.scopeId : (S.scopes['all'] ? 'all' : 'stage1');
    R.diffFilter = ['all','none','easy','normal','hard'].indexOf(gs.diffFilter) >= 0 ? gs.diffFilter : 'all';
    R.allItems = buildRadioBaseItems(R.scopeId);
    R.items = R.allItems.filter(radioMatches);
    const idx = R.items.findIndex(x => x.id === gs.itemId);
    if (idx >= 0) { R.idx = idx; R.emptyPrompt = false; }
    else {
      // 断点条目不在当前筛选（或数据变化）：保留筛选但定位到最近可用
      let pick = -1;
      const baseIdx = R.items.length ? 0 : -1;
      if (R.method === 'part_loop') {
        const base = R.allItems.find(x => x.id === gs.itemId);
        const inPart = base ? R.items.filter(x => x.stageId === base.stageId && x.part === base.part) : [];
        if (inPart.length) { R.idx = R.items.findIndex(x => x.id === inPart[0].id); } else { R.emptyPrompt = true; R.idx = 0; }
      } else if (R.items.length) R.idx = 0; else R.emptyPrompt = true;
    }
    R.showResume = true;
    R.idx = Math.max(0, Math.min(R.items.length - 1, R.idx || 0));
    radioRender();
    return;
  }
  R.showResume = false;
  R.scopeId = scopeId; R.diffFilter = opts.diffFilter && ['all','none','easy','normal','hard'].indexOf(opts.diffFilter) >= 0 ? opts.diffFilter : R.diffFilter;
  loadRadioScope(R.scopeId, R.diffFilter, { itemId: opts.itemId });
  radioRender();
}
function closeRadio() {
  radioStop();
  if (R.sessionStarted && R.status !== 'ended') { R.status = 'paused'; radioSaveGlobal('paused'); }
  $('#radioSettingsPanel').hidden = true;
  $('#radioPanel').hidden = true;
  R.immersive = false; $('#radioPanel').classList.remove('immersive');
  if (S.view === 'practice') { const screen = $('#screen'); if (screen) screen.dataset.page = 'practice'; renderItem(); }
  else { const screen = $('#screen'); if (screen) screen.dataset.page = S.view || 'home'; }
}
function setRadioImmersive(v) {
  R.immersive = !!v;
  $('#radioSettingsPanel').hidden = true;
  radioRenderImmersion(); renderRadioSettings(); radioRender();
}
function radioResumeContinue() {
  const gs = currentRadioSavedState(); if (!gs) return;
  radioApplyState(gs, { resetPosition: gs.status === 'ended' });
  R.showResume = false;
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  R.sessionStarted = true;
  radioStart();
}
function radioResumeFresh() {
  const gs = currentRadioSavedState(); if (!gs) return;
  radioApplyState(gs, { resetPosition: true });
  R.showResume = false;
  const rb = $('#resumeBox'); if (rb) rb.hidden = true;
  R.sessionStarted = true;
  radioStart();
}
function radioSettingsOpen() { renderRadioSettings(); $('#radioSettingsPanel').hidden = false; }
function radioApplyMethod(method) {
  if (!RADIO_METHOD_NAMES[method]) return;
  R.method = method; radioSavePrefs();
  if (!R.emptyPrompt) {
    if (method === 'part_loop') {
      const cur = radioCurrentItem();
      if (cur) {
        const inPart = R.items.filter(x => x.stageId === cur.stageId && x.part === cur.part);
        if (!inPart.length) { R.emptyPrompt = true; radioStop(); }
      }
    }
  }
  if (R.sessionStarted && R.playing) radioSaveGlobal('playing');
  radioRender();
}
function radioApplyFilter(v, fromChange) {
  if (['all','none','easy','normal','hard'].indexOf(v) < 0) return;
  const wasPlaying = R.playing;
  if (wasPlaying) radioStop();
  R.showResume = false;
  R.diffFilter = v;
  const ok = radioNormalizeAfterFilter(radioCurrentItem());
  radioSavePrefs();
  if (wasPlaying && ok && R.items.length) { R.playing = true; R.status = 'playing'; R.token++; radioSaveGlobal('playing'); radioRender(); radioLoop(); }
  else { R.status = ok ? 'idle' : 'idle'; R.playing = false; radioRender(); }
}
async function radioApplyScope(scopeId) {
  if (!S.scopes[scopeId]) {
    try {
      await withLoadNotice('正在加载所选范围…', async () => {
        if (scopeId === 'all') await ensureAllStagesLoaded();
        else { const sid = scopeStageId(scopeId); if (sid && !stageById(sid)) await ensureStageLoaded(sid); }
        if (scopeId === 'all') rebuildAllScope();
      });
      radioPopulateScopes();
    } catch (e) { toast('加载失败：' + (e.message || e)); radioPopulateScopes(); return; }
  }
  if (!S.scopes[scopeId]) return;
  const wasPlaying = R.playing;
  if (wasPlaying) radioStop();
  R.scopeId = scopeId; R.showResume = false;
  R.allItems = buildRadioBaseItems(scopeId);
  R.diffFilter = R.diffFilter; // preserve filter
  R.items = R.allItems.filter(radioMatches);
  R.idx = 0; R.emptyPrompt = !R.items.length;
  radioRender();
  if (wasPlaying && R.items.length) { R.sessionStarted = true; radioStart(); }
}
function radioApplyMode(mode) { if (!RADIO_MODE_NAMES[mode]) return; const was = R.playing; R.mode = mode; radioSavePrefs(); if (was) { radioStop(); radioStart(); } else radioRender(); }
function radioApplyRate(v) { v = Number(v); if (RADIO_RATES.indexOf(v) < 0) return; R.rate = v; try { radioAudio.playbackRate = R.rate; } catch (e) {} radioSavePrefs(); if (R.sessionStarted) radioSaveGlobal(R.playing ? 'playing' : 'paused'); radioRender(); }
function radioApplyPause(v) { v = Number(v); if (RADIO_PAUSES.indexOf(v) < 0) return; R.pause = v; radioSavePrefs(); if (R.sessionStarted) radioSaveGlobal(R.playing ? 'playing' : 'paused'); radioRender(); }
function radioApplyEnTimes(v) { R.enTimes = Number(v) === 1 ? 1 : 2; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); }
function radioApplyEnPauseTimes(v) { v = Number(v); R.enPauseTimes = [1,2,3].indexOf(v) >= 0 ? v : 2; radioSavePrefs(); if (R.playing) { radioStop(); radioStart(); } else radioRender(); }
function radioSetDifficulty(diff, silent) {
  const it = radioCurrentItem(); if (!it) return;
  const next = difficultyOf(it.id) === diff ? null : diff;
  setItemDifficulty(it, next).then(() => { renderRadioDifficulty(); });
  if (!silent) toast('已标记难度：' + (next ? DIFF_LABEL[next] : '未分级'));
}
function bindRadioEvents() {
  radioLoadPrefs();
  $('#enterRadio').addEventListener('click', () => openRadio(S.homeStageId || 'stage1'));
  $('#closeRadio').addEventListener('click', closeRadio);
  $('#radioSettingsBtn').addEventListener('click', radioSettingsOpen);
  $('#radioCourseTrigger').addEventListener('click', radioSettingsOpen);
  $('#closeRadioSettings').addEventListener('click', () => { $('#radioSettingsPanel').hidden = true; });
  $('#radioSettingsPanel').addEventListener('click', e => { if (e.target.id === 'radioSettingsPanel') $('#radioSettingsPanel').hidden = true; });
  $('#radioScope').addEventListener('change', e => radioApplyScope(e.target.value));
  $('#radioDiffFilter').addEventListener('change', e => radioApplyFilter(e.target.value, true));
  $('#radioToggle').addEventListener('click', radioToggle);
  $('#radioPrev').addEventListener('click', () => radioMoveSentence(-1));
  $('#radioNext').addEventListener('click', () => radioMoveSentence(1));
  $('#radioDifficulty').addEventListener('click', e => { const b = e.target.closest('[data-rdiff]'); if (b) radioSetDifficulty(b.dataset.rdiff); });
  $('#radioEnToggle').addEventListener('click', () => { R.showEn = !R.showEn; radioSavePrefs(); radioRender(); });
  $('#radioZhToggle').addEventListener('click', () => { R.showZh = !R.showZh; radioSavePrefs(); radioRender(); });
  $('#radioBody').addEventListener('click', () => { if (R.immersive) setRadioImmersive(false); });
  $('#radioImmersiveBtn').addEventListener('click', () => setRadioImmersive(!R.immersive));
  $('#radioMethodBtn').addEventListener('click', radioSettingsOpen);
  $('#radioPlayModeBtn').addEventListener('click', radioSettingsOpen);
  $('#radioEmptyFilterBtn').addEventListener('click', radioSettingsOpen);
  $('#radioEmptyPickBtn').addEventListener('click', radioSettingsOpen);
  $('#resumeBtn').addEventListener('click', () => {
    if (currentRadioSavedState() && currentRadioSavedState().status === 'ended') radioResumeFresh();
    else radioResumeContinue();
  });
  $('#resumeFreshBtn').addEventListener('click', radioResumeFresh);
  $$('#radioModes .state').forEach(b => b.addEventListener('click', () => radioApplyMode(b.dataset.rm)));
  $$('#radioMethods .state').forEach(b => b.addEventListener('click', () => radioApplyMethod(b.dataset.method)));
  $('#radioPause').addEventListener('change', e => radioApplyPause(e.target.value));
  $('#radioRate').addEventListener('change', e => radioApplyRate(e.target.value));
  $('#radioEnTimes').addEventListener('change', e => radioApplyEnTimes(e.target.value));
  $('#radioEnPauseTimes').addEventListener('change', e => radioApplyEnPauseTimes(e.target.value));
  const rpp = $('#radioSettingsPanel'); if (rpp) rpp.addEventListener('change', e => { /* value handlers bound above */ });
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
  if (R.playing) { radioStop(); R.status = 'paused'; if (R.sessionStarted) radioSaveGlobal('paused'); radioRender(); }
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

/* ---------- 离线资源 V3（按声音/阶段管理；Cache Storage 队列/暂停/只补缺失/检查修复/持久化） ---------- */
const OFFLINE = { status: null, statusMap: {}, queue: [], paused: false, running: false, current: null, gen: 0, loaded: false, timer: null, refreshSeq: 0, dbName: 'm1_test_offline_v1', db: null, dbPromise: null, dbReady: false, dbError: '', fresh: false, partsMap: {}, meta: {}, dbWriteChain: Promise.resolve(), failStreak: 0, pauseReason: '', matchTimeoutMs: 12000, openTimeoutMs: 8000, putTimeoutMs: 15000, lockToken: '', closing: false };
function offlineSupported() { return ('caches' in window); }
let OFFLINE_HEARTBEAT = null;
let OFFLINE_BC = null;
try {
  window.addEventListener('pagehide', () => {
    OFFLINE.closing = true;
    if (OFFLINE.running) { OFFLINE.paused = true; OFFLINE.pauseReason = '页面已关闭，下载已暂停'; try { offlineSave(); } catch (e) {} }
    offlineLockRelease();
  });
  window.addEventListener('beforeunload', () => { offlineLockRelease(); });
} catch (e) {}
try { if ('BroadcastChannel' in window) { OFFLINE_BC = new BroadcastChannel('m1_test_offline_sync'); OFFLINE_BC.addEventListener('message', e => { if (e && e.data && e.data.type === 'offline-changed') { refreshOfflineStatus().catch(() => {}); } }); } } catch (e) {}
function offlineBroadcastChanged() { try { if (OFFLINE_BC) OFFLINE_BC.postMessage({ type: 'offline-changed', tab: TAB_ID, ts: Date.now() }); } catch (e) {} }
function offlineReadLock() { try { const v = JSON.parse(localStorage.getItem(LS_OFFLINE_LOCK) || 'null'); return (v && typeof v === 'object') ? v : null; } catch (e) { return null; } }
function offlineLockHeldByOther() {
  const l = offlineReadLock(); if (!l || !l.tab || l.tab === TAB_ID) return false;
  return (Date.now() - Number(l.ts || 0)) < 8000;
}
function offlineLockStillOwned() {
  if (!OFFLINE.running) return true;
  const l = offlineReadLock();
  return !!(l && l.tab === TAB_ID && l.token && l.token === OFFLINE.lockToken);
}
function offlineLockAcquire() {
  if (offlineLockHeldByOther()) return false;
  const token = TAB_ID + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  OFFLINE.lockToken = token;
  try { localStorage.setItem(LS_OFFLINE_LOCK, JSON.stringify({ tab: TAB_ID, token: token, ts: Date.now() })); } catch (e) {}
  if (OFFLINE_HEARTBEAT) clearInterval(OFFLINE_HEARTBEAT);
  OFFLINE_HEARTBEAT = setInterval(() => {
    if (!OFFLINE.running) { clearInterval(OFFLINE_HEARTBEAT); OFFLINE_HEARTBEAT = null; return; }
    const l = offlineReadLock();
    // 只延长自己仍持有的锁；若被其他页接管（例如本页后台挂起超过8秒），绝不抢回
    if (l && l.tab === TAB_ID && l.token === OFFLINE.lockToken) {
      try { localStorage.setItem(LS_OFFLINE_LOCK, JSON.stringify({ tab: TAB_ID, token: OFFLINE.lockToken, ts: Date.now() })); } catch (e) {}
    }
  }, 2000);
  return true;
}
function offlineLockRelease() {
  if (OFFLINE_HEARTBEAT) { clearInterval(OFFLINE_HEARTBEAT); OFFLINE_HEARTBEAT = null; }
  const l = offlineReadLock();
  if (l && l.tab === TAB_ID && l.token === OFFLINE.lockToken) { try { localStorage.removeItem(LS_OFFLINE_LOCK); } catch (e) {} }
  OFFLINE.lockToken = '';
}
function offlineVoiceIds() { return ['en_emma', 'zh_xiaoxiao']; }
function entryStageId(e) { return Number(e && e.stageId) || 1; }
function partResourceIds(part, stageId, voiceIds) {
  const st = stageById(stageId || S.homeStageId || 'stage1');
  const p = st && st.parts.find(x => x.part === Number(part));
  if (!p) return [];
  const out = [], seen = {};
  (p.enResIds || []).concat(p.zhResIds || []).forEach(id => { if (id && !seen[id]) { seen[id] = true; out.push(id); } });
  return out;
}
function allStageResourceIds(stageId) {
  const st = stageById(stageId || S.homeStageId || 'stage1');
  const out = [], seen = {};
  (st ? st.items : []).forEach(it => {
    [it.audioResId, it.zhResId].forEach(id => { if (id && !seen[id]) { seen[id] = true; out.push(id); } });
  });
  return out;
}
function urlForRes(id) { const r = resourceFor(id); return r ? new URL(r.file, location.href).href : ''; }
/* ---------- 离线下载索引（IndexedDB m1_offline_v1，独立于学习记录库） ---------- */
function offlineOpenDbRaw() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('no-indexeddb'));
    const req = indexedDB.open(OFFLINE.dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('parts')) db.createObjectStore('parts', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('stages')) db.createObjectStore('stages', { keyPath: 'stageId' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('offline-db-open-failed'));
    req.onblocked = () => reject(new Error('offline-db-blocked'));
  });
}
function offlineDbGetAll(db, store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const rq = tx.objectStore(store).getAll();
    rq.onsuccess = () => resolve(rq.result || []);
    rq.onerror = () => reject(rq.error);
  });
}
async function offlineProbeLegacyCache(stages) {
  if (!offlineSupported()) return false;
  try {
    const cache = await promiseWithTimeout(caches.open(AUDIO_CACHE), 1500, 'open probe');
    // 小/正常缓存可用 keys() 快速判断是否有历史文件；超大缓存 keys() 失败或超时也按“有旧缓存”保守处理
    const keys = await promiseWithTimeout(cache.keys(), 600, 'keys probe');
    return !!(keys && keys.length);
  } catch (e) { return true; }
}
async function offlineDbInit() {
  if (OFFLINE.db && OFFLINE.dbReady) return OFFLINE.db;
  if (OFFLINE.dbPromise) return OFFLINE.dbPromise;
  OFFLINE.dbPromise = (async () => {
    try {
      const db = await promiseWithTimeout(offlineOpenDbRaw(), 8000, '离线数据库打开超时');
      OFFLINE.db = db;
      const [parts, metas] = await Promise.all([offlineDbGetAll(db, 'parts'), offlineDbGetAll(db, 'meta')]);
      OFFLINE.partsMap = {};
      parts.forEach(p => { OFFLINE.partsMap[p.key] = p; });
      OFFLINE.meta = {};
      metas.forEach(m => { OFFLINE.meta[m.key] = m.value; });
      if (!OFFLINE.meta.initialized) {
        // 首次启用索引：用少量代表音频探测旧缓存是否存在（不做全量扫描）
        let legacy = await offlineProbeLegacyCache(S.stages.length ? S.stages : [stageById('stage1')].filter(Boolean));
        OFFLINE.fresh = !legacy;
        OFFLINE.meta.initialized = true;
        OFFLINE.meta.fresh = OFFLINE.fresh;
        await offlineDbPutMeta('initialized', true);
        await offlineDbPutMeta('fresh', OFFLINE.fresh);
      } else {
        OFFLINE.fresh = !!OFFLINE.meta.fresh;
      }
      OFFLINE.dbReady = true;
      OFFLINE.dbError = '';
      return db;
    } catch (e) {
      OFFLINE.dbReady = false;
      OFFLINE.dbError = (e && e.message) || String(e);
      OFFLINE.dbPromise = null;
      return null;
    }
  })();
  try { return await OFFLINE.dbPromise; } finally { /* keep resolved promise for reuse */ }
}
function offlineDbPutMeta(key, value) {
  return new Promise((resolve, reject) => {
    const db = OFFLINE.db; if (!db) return resolve();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key: key, value: value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
function partSummaryKey(stageId, part) { return stageId + ':' + Number(part); }
async function offlineDbIndexPart(stageId, part, cachedIds, allIds) {
  if (!OFFLINE.dbReady) return;
  await offlineDbInit();
  if (!OFFLINE.db) return;
  const db = OFFLINE.db;
  const key = partSummaryKey(stageId, part);
  const present = Array.from(new Set(cachedIds));
  const total = allIds.length;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['files', 'parts'], 'readwrite');
    const filesStore = tx.objectStore('files');
    const partsStore = tx.objectStore('parts');
    let pending = present.length;
    if (!pending) {
      // still update part record below
    }
    present.forEach(id => {
      const rq = filesStore.get(id);
      rq.onsuccess = () => {
        const rec = rq.result || { id: id, owners: [] };
        if (!Array.isArray(rec.owners)) rec.owners = [];
        const okey = key;
        if (rec.owners.indexOf(okey) < 0) rec.owners.push(okey);
        rec.updatedAt = Date.now();
        filesStore.put(rec);
      };
    });
    const now = Date.now();
    const recPart = { key: key, stageId: stageId, part: Number(part), total: total, have: present.length, complete: total > 0 && present.length === total, status: total > 0 && present.length === total ? 'complete' : (present.length ? 'partial' : 'empty'), haveIds: present, verifiedAt: now };
    partsStore.put(recPart);
    OFFLINE.partsMap[key] = recPart;
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function stageMb(stageId) {
  const st = stageById(stageId || S.homeStageId || 'stage1');
  let en = 0, zh = 0;
  if (st) {
    const seen = {};
    st.items.forEach(it => {
      if (it.audioResId && !seen[it.audioResId]) { seen[it.audioResId] = 1; const r = resourceFor(it.audioResId); if (r && r.size) en += r.size; }
      if (it.zhResId && !seen[it.zhResId]) { seen[it.zhResId] = 1; const r = resourceFor(it.zhResId); if (r && r.size) zh += r.size; }
    });
  }
  return { en: (en / 1048576).toFixed(2) + 'MB', zh: (zh / 1048576).toFixed(2) + 'MB', all: ((en + zh) / 1048576).toFixed(2) + 'MB' };
}
function renderOfflineVoiceUI() {}
function offlineLoad() {
  OFFLINE.loaded = true;
  const o = readJsonLsSafe(LS_OFFLINE);
  OFFLINE.queue = []; OFFLINE.paused = false; OFFLINE.current = null;
  if (o && (o.v === 2 || o.v === 3) && Array.isArray(o.queue)) {
    const seen = new Set();
    o.queue.forEach(e => {
      const part = Number(e && (e.partNo !== undefined ? e.partNo : e.part));
      const sid = Number(e && e.stageId) || 1;
      const st = stageById(stageIdOfNum(sid));
      if (st && !st.parts.some(p => p.part === part)) return;
      const key = sid + '-' + part;
      if (seen.has(key)) return;
      seen.add(key);
      const state = (e.state === 'error' || e.state === 'paused') ? e.state : 'pending';
      const vids = ['en_emma', 'zh_xiaoxiao'];
      OFFLINE.queue.push({ part, stageId: sid, partKey: radioPartKey(stageIdOfNum(sid), part), voiceIds: vids, state, error: e.error || '', done: 0, total: 0 });
    });
    OFFLINE.paused = !!o.paused || OFFLINE.queue.length > 0; // 载入后不自动开跑，等用户点继续
    OFFLINE.queue.forEach(e => { if (e.state === 'running') e.state = 'paused'; });
  }
}
function readJsonLsSafe(key) { return readJsonLS(key, null); }
function offlineSave() {
  writeJsonLS(LS_OFFLINE, {
    v: 3, paused: OFFLINE.paused,
    queue: OFFLINE.queue.map(e => ({
      stageId: entryStageId(e), partNo: e.part, partKey: e.partKey || radioPartKey(stageIdOfNum(entryStageId(e)), e.part),
      voiceIds: ['en_emma', 'zh_xiaoxiao'], state: e.state, error: e.error || '',
    })),
    savedAt: new Date().toISOString(),
  });
}
function offlineJobForPart(part, stageId) {
  if (!OFFLINE.loaded) offlineLoad();
  const sid = stageId ? stageNumOf(stageId) : stageNumOf(S.homeStageId || 'stage1');
  const e = OFFLINE.queue.find(x => x.part === Number(part) && entryStageId(x) === sid);
  if (!e) return null;
  return { part: e.part, stageId: e.stageId, state: OFFLINE.paused && e.state !== 'error' ? (OFFLINE.running ? e.state : 'paused') : e.state, error: e.error, done: e.done, total: e.total };
}
function promiseWithTimeout(p, ms, label) {
  return new Promise((resolve, reject) => {
    let done = false;
    const tm = setTimeout(() => { if (!done) { done = true; reject(new Error(label || 'timeout')); } }, ms);
    Promise.resolve(p).then(v => { if (!done) { done = true; clearTimeout(tm); resolve(v); } },
      e => { if (!done) { done = true; clearTimeout(tm); reject(e); } });
  });
}
async function cachedUrlSet() {
  if (!offlineSupported()) return null;
  const cache = await promiseWithTimeout(caches.open(AUDIO_CACHE), 8000, 'caches.open timeout');
  const keys = await promiseWithTimeout(cache.keys(), 20000, 'cache.keys timeout');
  const set = new Set();
  keys.forEach(r => { try { set.add(new URL(r.url).pathname); } catch (e) {} });
  return set;
}
function resPath(id) {
  const r = resourceFor(id); if (!r || !r.file) return '';
  if (!S._basePath) S._basePath = new URL('./', location.href).pathname;
  return S._basePath + r.file;
}
async function computeOfflineStatus(voiceIds, stageId, cachedSet) {
  const vids = voiceIds || offlineVoiceIds();
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  const empty = { supported: false, voiceIds: vids, stageId: sid, parts: {}, all: { complete: false, have: 0, total: 0 } };
  if (!st || !offlineSupported()) return empty;
  let set = cachedSet;
  if (!set) { try { set = await cachedUrlSet(); } catch (e) { return empty; } }
  const parts = {};
  (st.parts || []).forEach(p => {
    const ids = partResourceIds(p.part, sid, vids);
    let have = 0;
    ids.forEach(id => { const rp = resPath(id); if (rp && set.has(rp)) have++; });
    parts[p.part] = { total: ids.length, have: have, complete: ids.length > 0 && have === ids.length };
  });
  const allIds = allStageResourceIds(sid);
  let allHave = 0; allIds.forEach(id => { const rp = resPath(id); if (rp && set.has(rp)) allHave++; });
  return { supported: true, voiceIds: vids, stageId: sid, parts: parts, all: { total: allIds.length, have: allHave, complete: allIds.length > 0 && allHave === allIds.length } };
}
function offlineSummaryHTML(stageId) {
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  const s = offlineStageStatus(sid);
  const m = stageMb(sid);
  if (!s) return '正在检查离线状态…';
  if (!s.supported) return s.error && s.error !== 'no-caches-api' ? '离线缓存检查暂时失败（' + escapeHtml(s.error) + '），请稍后重新打开离线资源或刷新重试。' : '当前环境不支持 Cache Storage 离线缓存（微信内置浏览器或隐私/无痕模式不支持），请改用系统 Safari/Chrome/Edge 普通窗口打开本页再下载。';
  const doneParts = Object.values(s.parts || {}).filter(p => p.complete).length;
  const totalParts = st ? st.parts.length : 0;
  const pkg = `英文 Emma ${m.en} + 中文 ${m.zh} = ${m.all}`;
  const unk = s.hasUnknown ? ` · ${s.unknownParts} 部分历史记录待确认（点「只补缺失 / 检查修复」识别，已存在文件不会重下）` : '';
  return `<b>${st ? st.stageName : ''}离线包</b>：${pkg}<br>` +
    `整个${st ? st.stageName : ''}：已确认缓存 ${s.all.have} / ${s.all.total} 个音频文件 · 已完整下载 ${doneParts} / ${totalParts} 部分（${s.all.complete ? '已完整离线' : '未完整离线'}）${unk}`;
}
function offlineHomeSummaryText(stageId) {
  const sid = stageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  const s = offlineStageStatus(sid);
  const m = stageMb(sid);
  if (!s) return '正在检查离线状态…';
  if (!s.supported) return '当前环境不支持离线缓存';
  const snum = stageNumOf(sid);
  const q = OFFLINE.queue.filter(e => entryStageId(e) === snum);
  if (OFFLINE.running || q.length) {
    const cur = OFFLINE.current;
    if (OFFLINE.running && cur && cur.stageId === snum && cur.total) return `离线下载中 ${cur.done}/${cur.total} · 队列 ${q.length} 部分`;
    if (OFFLINE.running && (!cur || cur.stageId !== snum)) return q.length ? `离线队列 ${q.length} 部分（其他阶段下载中）` : '';
    if (OFFLINE.running) return `离线下载中 · 队列 ${q.length} 部分`;
    return OFFLINE.paused ? `离线队列已暂停 · 还有 ${q.length} 部分` : `离线队列 ${q.length} 部分`;
  }
  const stageName = st ? st.stageName : '';
  if (s.all.complete) return `整个${stageName}已完整离线（${m.en}+${m.zh}=${m.all}）`;
  const doneParts = Object.values(s.parts || {}).filter(p => p.complete).length;
  const unk = s.hasUnknown ? ` · ${s.unknownParts} 部分待确认` : '';
  return `离线：已完整下载 ${doneParts} / ${(st ? st.parts.length : 0)} 部分 · 音频 ${s.all.have}/${s.all.total}${unk}`;
}
function updateOfflineHomeUI() {
  const hs = homeStage();
  const el = $('#homeOfflineSummary'); if (!el || !hs) return;
  const s = offlineStageStatus(hs.stageId);
  if (!s) { el.textContent = '检查中…'; el.className = ''; return; }
  if (!s.supported) { el.textContent = '当前环境不支持离线缓存'; el.className = 'warn'; return; }
  el.textContent = offlineHomeSummaryText(hs.stageId);
  const snum = stageNumOf(hs.stageId);
  const q = OFFLINE.queue.filter(e => entryStageId(e) === snum);
  el.className = (s.all.complete && !q.length) ? 'ok' : (OFFLINE.running ? 'warn' : '');
  const hp = $('#homeStagePill'); // no-op
}
function buildOfflineStatusFromDb(stageId) {
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const vids = offlineVoiceIds();
  const empty = { supported: false, error: '', voiceIds: vids, stageId: sid, parts: {}, all: { complete: false, have: 0, total: 0 }, hasUnknown: false, unknownParts: 0 };
  const st = stageById(sid);
  if (!offlineSupported()) return Object.assign({}, empty, { error: 'no-caches-api' });
  if (!OFFLINE.dbReady) return Object.assign({}, empty, { supported: !OFFLINE.dbError, error: OFFLINE.dbError ? ('db:' + OFFLINE.dbError) : '', checking: true });
  if (!st) return Object.assign({}, empty, { supported: true });
  const parts = {}; const presentAll = new Set(); let unknownParts = 0;
  (st.parts || []).forEach(pr => {
    const ids = partResourceIds(pr.part, sid, vids);
    const total = ids.length;
    const key = partSummaryKey(sid, pr.part);
    const rec = OFFLINE.partsMap[key];
    if (!rec || Number(rec.total) !== total) {
      if (OFFLINE.fresh) parts[pr.part] = { total: total, have: 0, complete: false, status: 'empty', verifiedAt: null };
      else { parts[pr.part] = { total: total, have: 0, complete: false, status: 'unknown', verifiedAt: null }; unknownParts++; }
    } else {
      const haveIds = Array.isArray(rec.haveIds) ? rec.haveIds : [];
      const have = Math.min(total, haveIds.length);
      const complete = total > 0 && have === total;
      parts[pr.part] = { total: total, have: have, complete: complete, status: complete ? 'complete' : (have ? 'partial' : 'empty'), verifiedAt: rec.verifiedAt || null };
      haveIds.forEach(id => presentAll.add(id));
    }
  });
  const allIds = allStageResourceIds(sid);
  let allHave = 0; allIds.forEach(id => { if (presentAll.has(id)) allHave++; });
  return { supported: true, error: '', voiceIds: vids, stageId: sid, parts: parts,
    all: { total: allIds.length, have: allHave, complete: allIds.length > 0 && allHave === allIds.length },
    hasUnknown: unknownParts > 0, unknownParts: unknownParts };
}
async function offlineDbReloadSummaries() {
  if (!OFFLINE.dbReady || !OFFLINE.db) return;
  try {
    const parts = await offlineDbGetAll(OFFLINE.db, 'parts');
    OFFLINE.partsMap = {};
    parts.forEach(p => { OFFLINE.partsMap[p.key] = p; });
  } catch (e) {}
}
async function refreshOfflineStatus(stageId) {
  const seq = ++OFFLINE.refreshSeq;
  if (!OFFLINE.loaded) offlineLoad();
  if (!OFFLINE.dbReady) await offlineDbInit();
  else await offlineDbReloadSummaries();
  if (seq !== OFFLINE.refreshSeq) return;
  let sid = stageId;
  if ((S.view === 'home' || S.view === 'parts') && $('#offlinePanel').hidden) {
    S.offlineStageId = S.homeStageId || 'stage1';
    sid = S.offlineStageId;
  }
  if (!sid) sid = (!$('#offlinePanel').hidden ? (S.offlineStageId || S.homeStageId) : (S.homeStageId || 'stage1')) || 'stage1';
  const status = buildOfflineStatusFromDb(sid);
  if (seq !== OFFLINE.refreshSeq) return;
  OFFLINE.statusMap = OFFLINE.statusMap || {};
  OFFLINE.statusMap[sid] = status;
  OFFLINE.status = status;
  updateOfflineHomeUI();
  if (S.view === 'parts') renderPartsList();
  if (!$('#offlinePanel').hidden) renderOfflinePanel();
}
function offlineProgressText() {
  const st = stageById(S.offlineStageId || S.homeStageId || 'stage1');
  const s = offlineStageStatus(st ? st.stageId : 'stage1');
  if (OFFLINE.running) {
    const cur = OFFLINE.current;
    if (cur && cur.part) {
      const cst = stageById(stageIdOfNum(cur.stageId || 1));
      if (cur.total) return `${cst ? cst.stageName : ''}第${cur.part}部分下载中 ${cur.done}/${cur.total}（只下载缺失文件）`;
      return `${cst ? cst.stageName : ''}第${cur.part}部分：准备下载（只下载缺失文件）…`;
    }
    return '准备下载…';
  }
  if (OFFLINE.queue.length && OFFLINE.paused) {
    const errs = OFFLINE.queue.filter(e => e.state === 'error').length;
    return (OFFLINE.pauseReason ? OFFLINE.pauseReason + '：' : '队列已暂停：') + `剩余 ${OFFLINE.queue.length} 部分` + (errs ? `（${errs} 部分有失败，可点「继续」重试）` : '') + '。点击「▶ 继续未完成下载」只补缺失文件。';
  }
  if (s && !s.supported) return '当前浏览器不支持离线缓存（微信内置浏览器或隐私/无痕模式不支持），请改用系统 Safari 或 Chrome 普通窗口打开本页再下载。';
  if (s && s.supported && s.all.complete) return `整个${st ? st.stageName : ''}已完整离线，可离线使用。`;
  if (s && s.supported) return `可点击「下载整个${st ? st.stageName : ''}」，也可按部分加入队列连续下载。`;
  return '';
}
function offlineProgressPercent() {
  const s = offlineStageStatus(S.offlineStageId || S.homeStageId || 'stage1');
  if (OFFLINE.running && OFFLINE.current && OFFLINE.current.total && OFFLINE.current.stageId === stageNumOf(S.offlineStageId || S.homeStageId || 'stage1')) return Math.round(OFFLINE.current.done / OFFLINE.current.total * 100);
  if (s && s.supported && s.all.total) return Math.round(s.all.have / s.all.total * 100);
  return 0;
}
function offlineProgressSnapshot() {
  return { pct: offlineProgressPercent() };
}
function offlineUpdateUI() {
  const sid = S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  const s = offlineStageStatus(sid);
  const sum = $('#offlineSummary'); if (sum) sum.innerHTML = offlineSummaryHTML(sid);
  const bar = $('#offlineProgressBar');
  if (bar) {
    let pct = offlineProgressPercent();
    if (OFFLINE.running && OFFLINE.current && OFFLINE.current.total && OFFLINE.current.stageId === stageNumOf(sid)) pct = Math.round(OFFLINE.current.done / OFFLINE.current.total * 100);
    bar.style.width = pct + '%';
  }
  const pt = $('#offlineProgress'); if (pt) pt.textContent = offlineProgressText();
  const tabs = $('#offlineStageTabs');
  if (tabs) tabs.innerHTML = S.stages.map(x => `<button class="state ${x.stageId === sid ? 'on' : ''}" data-ostage="${x.stageId}">${escapeHtml(x.stageName)}</button>`).join('');
  const stName = st ? st.stageName : '';
  const dl = $('#downloadAllBtn'); if (dl) { dl.disabled = OFFLINE.running || (s && !s.supported); dl.textContent = OFFLINE.running ? '⬇ 下载中…' : (s && s.all.complete && !OFFLINE.queue.some(e => entryStageId(e) === stageNumOf(sid)) ? '✓ 已全部离线（可检查修复）' : `⬇ 下载整个${stName}`); }
  const pause = $('#offlinePauseBtn');
  if (pause) {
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
  if (list && st) {
    list.innerHTML = st.parts.map(p => {
      const expTotal = partResourceIds(p.part, sid, offlineVoiceIds()).length;
      const stt = (s && s.parts && s.parts[p.part]) || { total: expTotal, have: 0, complete: false };
      const job = offlineJobForPart(p.part, sid);
      let label = stt.status === 'unknown' ? '状态待确认' : (stt.complete ? '已下载' : (stt.have ? `部分 ${stt.have}/${stt.total}` : '未下载'));
      let extra = '';
      if (job) {
        if (job.state === 'running') { extra = job.total ? ` · 下载中 ${job.done}/${job.total}` : ' · 下载中…'; label = '队列中'; }
        else if (job.state === 'pending') { label = '排队中'; }
        else if (job.state === 'paused') { label = '已暂停'; }
        else if (job.state === 'error') { label = '失败：' + (job.error || '网络错误'); }
      }
      const unsupported = s && !s.supported;
      const checking = !s;
      const btn = unsupported
        ? `<button class="btn" disabled>离线不可用</button>`
        : checking ? `<button class="btn" disabled>检查中…</button>`
        : (job
          ? (job.state === 'error' ? `<button class="btn" data-oretry="${p.part}" data-ostage="${sid}">重试</button>` : `<button class="btn" disabled>${job.state === 'pending' ? '排队中' : job.state === 'paused' ? '已暂停' : '下载中'}</button>`)
          : `<button class="btn" data-odl="${p.part}" data-ostage="${sid}" ${OFFLINE.running ? 'disabled' : ''}>${stt.complete ? '删除' : (stt.status === 'unknown' ? '检查/补全' : (stt.have ? '补全' : '下载'))}</button>`);
      return `<div class="offline-row">
        <div class="ol-title">第${p.part}部分 · ${escapeHtml(p.title)}<div class="ol-sub">${p.total} 句 · ${stt.total} 个音频文件 · ${escapeHtml(label + extra)}</div></div>
        ${btn}
      </div>`;
    }).join('');
  }
  if (S.view === 'parts') renderPartsList();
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
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 15000);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '?'));
      return res;
    } catch (e) { lastErr = e; }
    finally { clearTimeout(tm); }
    if (attempt < 2) await new Promise(r => setTimeout(r, 300));
  }
  throw lastErr || new Error('下载失败');
}
function offlineThrowIfLockLost() {
  if (OFFLINE.closing) return;
  if (!offlineLockStillOwned()) { const er = new Error('下载锁已被其他页面接管'); er.code = 'OFFLINE_LOCK_LOST'; throw er; }
}
async function offlineDownloadPart(entry, onProgress) {
  if (!offlineSupported()) throw new Error('当前环境不支持离线缓存');
  await offlineDbInit();
  offlineThrowIfLockLost();
  const gen = OFFLINE.gen;
  const sid = stageIdOfNum(entryStageId(entry));
  let cache;
  try { cache = await promiseWithTimeout(caches.open(AUDIO_CACHE), OFFLINE.openTimeoutMs || 8000, '缓存打开超时'); }
  catch (e) { const er = new Error('离线缓存打开超时，请稍后重试'); er.code = 'OFFLINE_CACHE_TIMEOUT'; throw er; }
  const ids = partResourceIds(entry.part, sid, entry.voiceIds || offlineVoiceIds());
  const urlById = ids.map(id => urlForRes(id));
  // 不用 cache.keys() 全量枚举（Safari 在离线文件很多时会很慢甚至卡住），逐个 cache.match 只查本部分
  const existFlags = new Array(ids.length).fill(false);
  const EB = 40;
  for (let i = 0; i < ids.length; i += EB) {
    offlineThrowIfLockLost();
    const end = Math.min(ids.length, i + EB);
    const chunk = [];
    for (let k = i; k < end; k++) chunk.push(k);
    let flags;
    try {
      flags = await promiseWithTimeout(Promise.all(chunk.map(async k => {
        const u = urlById[k]; if (!u) return false;
        try { return !!(await cache.match(u)); } catch (e) { return false; }
      })), OFFLINE.matchTimeoutMs || 12000, '离线缓存查询超时，请稍后重试');
    } catch (e) { const er = new Error('离线缓存查询超时，请稍后重试'); er.code = 'OFFLINE_CACHE_TIMEOUT'; throw er; }
    chunk.forEach((k, idx) => { existFlags[k] = flags[idx]; });
  }
  const todo = [];
  for (let k = 0; k < ids.length; k++) { if (!existFlags[k] && urlById[k]) todo.push(k); }
  const existingIds = ids.filter((_, k) => existFlags[k]);
  offlineThrowIfLockLost();
  // 先把已存在的旧缓存文件登记进索引（不重新下载）
  if (existingIds.length) await offlineDbIndexPart(sid, entry.part, existingIds, ids);
  if (!todo.length) { onProgress(0, 0); return 0; }
  let done = 0, errors = 0, stopped = false;
  const total = todo.length;
  const successFlags = new Array(ids.length).fill(false);
  let lockLost = false;
  entry.total = total; entry.done = 0;
  const worker = async () => {
    while (!stopped) {
      if (OFFLINE.paused || OFFLINE.gen !== gen) { stopped = true; break; }
      if (!OFFLINE.closing && !offlineLockStillOwned()) { lockLost = true; stopped = true; break; }
      const k = todo.shift(); if (k === undefined) break;
      const u = urlById[k];
      try {
        if (urlById[k] === undefined) { errors++; }
        else {
          const res = await offlineFetchOne(u);
          if (OFFLINE.gen !== gen) { stopped = true; break; }
          await promiseWithTimeout(cache.put(u, res), OFFLINE.putTimeoutMs || 15000, '缓存写入超时');
          successFlags[k] = true;
        }
      } catch (e) { errors++; }
      done++;
      entry.done = done;
      onProgress(done, total);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (OFFLINE.gen !== gen) return 0;
  if (!OFFLINE.closing && (lockLost || !offlineLockStillOwned())) { const er = new Error('下载锁已被其他页面接管'); er.code = 'OFFLINE_LOCK_LOST'; throw er; }
  const cachedNow = ids.filter((_, k) => existFlags[k] || successFlags[k]);
  if (OFFLINE.dbReady) await offlineDbIndexPart(sid, entry.part, cachedNow, ids);
  if (OFFLINE.paused) return { paused: true, errors, total: ids.length };
  if (errors) throw new Error(`${errors} 个音频下载失败，点击重试或「只补缺失 / 检查修复」`);
  return total - todo.length;
}
async function offlineProcess() {
  if (OFFLINE.running) return;
  if (!OFFLINE.queue.some(e => e.state === 'pending')) { OFFLINE.paused = OFFLINE.queue.length > 0; offlineSave(); offlineUpdateUI(); return; }
  if (offlineLockHeldByOther()) {
    OFFLINE.paused = true; OFFLINE.pauseReason = '另一个页面正在下载离线资源';
    offlineSave(); offlineUpdateUI(); toast('另一个页面正在下载离线资源，请先在该页面完成或暂停'); return;
  }
  if (!offlineLockAcquire()) { toast('另一个页面正在下载离线资源，请稍后'); return; }
  OFFLINE.running = true; OFFLINE.paused = false; offlineSave(); offlineUpdateUI();
  const gen = OFFLINE.gen;
  try {
    while (OFFLINE.gen === gen && !OFFLINE.paused && offlineLockStillOwned()) {
      const entry = OFFLINE.queue.find(e => e.state === 'pending');
      if (!entry) break;
      entry.state = 'running'; entry.error = ''; entry.done = 0; entry.total = 0;
      OFFLINE.current = { part: entry.part, stageId: entryStageId(entry), done: 0, total: 0 };
      const entryToken = OFFLINE.gen;
      offlineSave(); offlineUpdateUI();
      try {
        const needSid = stageIdOfNum(entryStageId(entry));
        if (!stageById(needSid)) await ensureStageLoaded(needSid);
        const res = await offlineDownloadPart(entry, (done, total) => {
          if (OFFLINE.current) { OFFLINE.current.done = done; OFFLINE.current.total = total; }
          offlineScheduleUI();
        });
        if (OFFLINE.gen !== gen || OFFLINE.gen !== entryToken) break;
        OFFLINE.failStreak = 0; OFFLINE.pauseReason = '';
        if (res && res.paused) {
          if (OFFLINE.paused) { entry.state = 'paused'; OFFLINE.current = null; await refreshOfflineStatus(); offlineSave(); break; }
          entry.state = 'pending'; OFFLINE.current = null; await refreshOfflineStatus(); offlineSave(); continue;
        }
        OFFLINE.queue = OFFLINE.queue.filter(e => e !== entry);
        OFFLINE.current = null;
        const cst = stageById(stageIdOfNum(entryStageId(entry)));
        await refreshOfflineStatus();
        offlineBroadcastChanged();
        toast(`${cst ? cst.stageName : ''}第${entry.part}部分离线下载完成`);
        offlineSave(); offlineUpdateUI();
        if (OFFLINE.timer) { clearTimeout(OFFLINE.timer); OFFLINE.timer = null; }
      } catch (e) {
        if (OFFLINE.gen !== gen) break;
        if (OFFLINE.closing) { entry.state = 'paused'; OFFLINE.current = null; try { offlineSave(); } catch (e2) {} break; }
        entry.state = 'error'; entry.error = (e && e.message) || String(e);
        OFFLINE.current = null;
        OFFLINE.failStreak = (OFFLINE.failStreak || 0) + 1;
        const isCacheTimeout = e && e.code === 'OFFLINE_CACHE_TIMEOUT';
        const isLockLost = e && e.code === 'OFFLINE_LOCK_LOST';
        if (isLockLost) {
          OFFLINE.paused = true;
          OFFLINE.pauseReason = '下载锁已被其他页面接管，已暂停';
          OFFLINE.queue.forEach(x => { if (x.state === 'pending' || x.state === 'running') x.state = 'paused'; });
          await refreshOfflineStatus();
          offlineSave(); offlineUpdateUI();
          toast(OFFLINE.pauseReason);
          break;
        }
        if (isCacheTimeout || OFFLINE.failStreak >= 1) {
          OFFLINE.paused = true;
          OFFLINE.pauseReason = isCacheTimeout ? '离线缓存响应超时，已自动暂停' : '下载失败，已自动暂停';
          OFFLINE.queue.forEach(x => { if (x.state === 'pending') x.state = 'paused'; });
          await refreshOfflineStatus();
          offlineSave(); offlineUpdateUI();
          toast(OFFLINE.pauseReason + '；请稍后点「继续未完成下载」重试');
          break;
        }
        await refreshOfflineStatus();
        offlineSave(); offlineUpdateUI();
      }
    }
  } finally {
    if (OFFLINE.gen === gen) {
      OFFLINE.current = null;
      if (OFFLINE.paused && OFFLINE.queue.some(e => e.state === 'running')) OFFLINE.queue.forEach(e => { if (e.state === 'running') e.state = 'paused'; });
      await refreshOfflineStatus();
      OFFLINE.running = false;
      offlineLockRelease();
      offlineBroadcastChanged();
      offlineSave(); offlineUpdateUI(); updateOfflineHomeUI();
      if (S.view === 'home') renderHome();
    }
  }
}
function enqueuePart(part, stageId) {
  part = Number(part);
  const sid = stageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  if (!st || !st.parts.some(p => p.part === part)) return;
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (!OFFLINE.loaded) offlineLoad();
  if (offlineLockHeldByOther()) { toast('另一个页面正在下载离线资源，请先在该页面完成或暂停'); return; }
  const snum = stageNumOf(sid);
  const s = offlineStageStatus(sid);
  const partStat = s && s.parts && s.parts[part];
  if (partStat && partStat.complete && !OFFLINE.queue.some(e => e.part === part && entryStageId(e) === snum)) { toast(`${st.stageName}第${part}部分已经完整离线`); return; }
  const exist = OFFLINE.queue.find(e => e.part === part && entryStageId(e) === snum);
  if (exist) {
    if (exist.state === 'error') { exist.state = 'pending'; exist.error = ''; exist.voiceIds = offlineVoiceIds(); }
    else if (OFFLINE.running || !OFFLINE.paused) { toast(`${st.stageName}第${part}部分已在下载队列中`); return; }
  } else {
    OFFLINE.queue.push({ part, stageId: snum, partKey: radioPartKey(sid, part), voiceIds: offlineVoiceIds(), state: 'pending', error: '', done: 0, total: 0 });
  }
  OFFLINE.paused = false; OFFLINE.pauseReason = ''; OFFLINE.failStreak = 0;
  offlineSave(); offlineUpdateUI();
  offlineProcess();
}
function enqueueAll(stageId) {
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  if (!st) return;
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (!OFFLINE.loaded) offlineLoad();
  if (offlineLockHeldByOther()) { toast('另一个页面正在下载离线资源，请先在该页面完成或暂停'); return; }
  if (OFFLINE.running) { toast('正在下载中，请稍候…'); return; }
  const snum = stageNumOf(sid);
  const s = offlineStageStatus(sid);
  const incomplete = st.parts.filter(p => !(s && s.parts && s.parts[p.part] && s.parts[p.part].complete));
  OFFLINE.queue.forEach(e => { if (entryStageId(e) === snum && (e.state === 'error' || e.state === 'paused')) { e.state = 'pending'; e.error = ''; } });
  let added = 0;
  incomplete.forEach(p => {
    if (!OFFLINE.queue.some(e => e.part === p.part && entryStageId(e) === snum)) {
      OFFLINE.queue.push({ part: p.part, stageId: snum, partKey: radioPartKey(sid, p.part), voiceIds: offlineVoiceIds(), state: 'pending', error: '', done: 0, total: 0 }); added++;
    } else { const e = OFFLINE.queue.find(x => x.part === p.part && entryStageId(x) === snum); if (e.state !== 'pending') { e.state = 'pending'; e.error = ''; } }
  });
  if (!OFFLINE.queue.length) { toast(`整个${st.stageName}已完整离线，可点「只补缺失 / 检查修复」检查`); offlineUpdateUI(); return; }
  OFFLINE.queue.sort((a, b) => (entryStageId(a) - entryStageId(b)) || (a.part - b.part));
  OFFLINE.paused = false; OFFLINE.pauseReason = ''; OFFLINE.failStreak = 0;
  offlineSave(); offlineUpdateUI();
  if (added) toast(`已加入${st.stageName}离线队列：${added} 个部分（共 ${OFFLINE.queue.length} 部分）`);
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
  if (offlineLockHeldByOther()) { toast('另一个页面正在下载离线资源，请先在该页面完成或暂停'); return; }
  if (OFFLINE.running) {
    OFFLINE.paused = false; OFFLINE.pauseReason = '';
    offlineSave(); offlineUpdateUI();
    return;
  }
  OFFLINE.failStreak = 0;
  OFFLINE.queue.forEach(e => { if (e.state !== 'running') { e.state = 'pending'; e.error = ''; } });
  OFFLINE.paused = false; OFFLINE.pauseReason = '';
  offlineSave(); offlineUpdateUI();
  offlineProcess();
}
async function offlineRepair(stageId) {
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (OFFLINE.running) { toast('正在下载中，暂停后可检查修复'); return; }
  const sid = stageId || S.offlineStageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  if (!st) return;
  await refreshOfflineStatus();
  const s = offlineStageStatus(sid);
  if (!s || !s.supported) { toast('当前环境不支持离线缓存'); return; }
  const snum = stageNumOf(sid);
  if (s.all.complete && !OFFLINE.queue.some(e => entryStageId(e) === snum)) {
    toast(`检查完成：整个${st.stageName}音频已完整离线，无需补齐`);
    offlineUpdateUI(); updateOfflineHomeUI(); return;
  }
  const incomplete = st.parts.filter(p => !s.parts[p.part] || !s.parts[p.part].complete);
  OFFLINE.queue.forEach(e => { if (entryStageId(e) === snum && (e.state === 'error' || e.state === 'paused')) { e.state = 'pending'; e.error = ''; } });
  let added = 0;
  incomplete.forEach(p => { if (!OFFLINE.queue.some(e => e.part === p.part && entryStageId(e) === snum)) { OFFLINE.queue.push({ part: p.part, stageId: snum, partKey: radioPartKey(sid, p.part), voiceIds: offlineVoiceIds(), state: 'pending', error: '', done: 0, total: 0 }); added++; } });
  OFFLINE.queue.sort((a, b) => (entryStageId(a) - entryStageId(b)) || (a.part - b.part));
  if (!OFFLINE.queue.length) { toast('检查完成：没有缺失音频'); offlineUpdateUI(); return; }
  OFFLINE.paused = false; OFFLINE.running = false;
  offlineSave(); offlineUpdateUI();
  toast(`检查修复：已加入 ${OFFLINE.queue.length} 个缺失部分（只下载缺失文件）`);
  offlineProcess();
}
function resourceNeededByUnknownPart(resId, excludeKey) {
  if (OFFLINE.fresh) return false;
  for (const st of S.stages) {
    for (const pr of (st.parts || [])) {
      const key = partSummaryKey(st.stageId, pr.part);
      if (key === excludeKey) continue;
      const rec = OFFLINE.partsMap[key];
      if (rec && rec.status && rec.status !== 'unknown') continue;
      if (partResourceIds(pr.part, st.stageId).indexOf(resId) >= 0) return true;
    }
  }
  return false;
}
async function deletePart(part, stageId) {
  part = Number(part);
  const sid = stageId || S.homeStageId || 'stage1';
  const st = stageById(sid);
  if (!st) return;
  const snum = stageNumOf(sid);
  if (OFFLINE.running && OFFLINE.queue.some(e => e.part === part && entryStageId(e) === snum)) { toast('该部分正在下载，请先暂停或稍候'); return; }
  if (!offlineSupported()) { toast('当前环境不支持离线缓存'); return; }
  if (offlineLockHeldByOther()) { toast('另一个页面正在下载离线资源，请先在该页面完成或暂停'); return; }
  const existing = OFFLINE.queue.find(e => e.part === part && entryStageId(e) === snum);
  if (existing) { OFFLINE.queue = OFFLINE.queue.filter(e => e !== existing); offlineSave(); }
  try {
    await offlineDbInit();
    const key = partSummaryKey(sid, part);
    const ids = partResourceIds(part, sid);
    const present = new Set();
    if (OFFLINE.dbReady && OFFLINE.db) {
      const db = OFFLINE.db;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        ids.forEach(id => {
          const rq = store.get(id);
          rq.onsuccess = () => {
            const rec = rq.result; if (!rec) return;
            const owners = (rec.owners || []).filter(o => o !== key);
            if (!owners.length) {
              if (resourceNeededByUnknownPart(id, key)) { rec.owners = []; rec.legacyKeep = true; rec.updatedAt = Date.now(); store.put(rec); }
              else { store.delete(id); present.add(id); }
            } else { rec.owners = owners; rec.updatedAt = Date.now(); store.put(rec); }
          };
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      // part 记录改为未下载
      const now = Date.now();
      const recEmpty = { key: key, stageId: sid, part: part, total: ids.length, have: 0, complete: false, status: 'empty', haveIds: [], verifiedAt: now };
      OFFLINE.partsMap[key] = recEmpty;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('parts', 'readwrite');
        tx.objectStore('parts').put(recEmpty);
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
      });
    }
    let n = 0;
    if (offlineSupported()) {
      const cache = await caches.open(AUDIO_CACHE);
      for (const id of present) {
        if (await cache.delete(urlForRes(id))) n++;
      }
    }
    toast(`已删除${st.stageName}第${part}部分离线文件 ${n} 个` + (present.size < ids.length ? '（其他已下载部分仍共用的音频保留）' : ''));
  } catch (e) { toast('删除失败：' + (e.message || e)); }
  finally { await refreshOfflineStatus(); offlineUpdateUI(); offlineBroadcastChanged(); }
}
async function deleteAllOffline() {
  OFFLINE.gen++;
  OFFLINE.queue = []; OFFLINE.paused = false; OFFLINE.current = null;
  OFFLINE.running = false;
  offlineSave();
  try {
    if (offlineSupported()) await caches.delete(AUDIO_CACHE);
    if (OFFLINE.dbReady && OFFLINE.db) {
      const db = OFFLINE.db; const now = Date.now(); const recs = [];
      S.stages.forEach(stx => (stx.parts || []).forEach(pr => {
        const ids = partResourceIds(pr.part, stx.stageId);
        const rec = { key: partSummaryKey(stx.stageId, pr.part), stageId: stx.stageId, part: pr.part, total: ids.length, have: 0, complete: false, status: 'empty', haveIds: [], verifiedAt: now };
        recs.push(rec); OFFLINE.partsMap[rec.key] = rec;
      }));
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['files', 'parts'], 'readwrite');
        tx.objectStore('files').clear();
        recs.forEach(r => tx.objectStore('parts').put(r));
        tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
      });
      OFFLINE.fresh = true;
      try { await offlineDbPutMeta('fresh', true); } catch (e) {}
    }
    if (OFFLINE.timer) { clearTimeout(OFFLINE.timer); OFFLINE.timer = null; }
    toast(offlineSupported() ? '已删除全部离线音频缓存和下载队列' : '已清空离线下载队列（当前浏览器不支持离线缓存）');
  } catch (e) { toast('删除失败：' + (e.message || e)); }
  await refreshOfflineStatus();
  offlineBroadcastChanged();
  offlineUpdateUI(); updateOfflineHomeUI();
  if (S.view === 'home') renderHome();
  if (S.view === 'parts') renderPartsList();
}
async function openOffline() {
  closeAllPanels();
  if (!OFFLINE.loaded) offlineLoad();
  S.offlineStageId = S.homeStageId || 'stage1';
  const panel = $('#offlinePanel'); panel.hidden = false;
  renderOfflinePanel();
  await offlineDbInit();
  await refreshOfflineStatus(S.offlineStageId);
  // 其余阶段后台加载，不阻塞离线面板首屏
  ensureAllStagesLoaded().then(async () => {
    if (OFFLINE.fresh && !Object.keys(OFFLINE.partsMap || {}).length) {
      const legacy = await offlineProbeLegacyCache(S.stages);
      if (legacy) { OFFLINE.fresh = false; try { await offlineDbPutMeta('fresh', false); } catch (e) {} }
    }
    if (!panel.hidden) { renderOfflinePanel(); await refreshOfflineStatus(S.offlineStageId); }
  }).catch(() => {});
}
function bindOfflineEvents() {
  $('#offlineBtn').addEventListener('click', openOffline);
  $('#closeOffline').addEventListener('click', () => { $('#offlinePanel').hidden = true; });
  $('#offlinePanel').addEventListener('click', e => { if (e.target.id === 'offlinePanel') $('#offlinePanel').hidden = true; });
  $('#downloadAllBtn').addEventListener('click', () => enqueueAll(S.offlineStageId || S.homeStageId));
  $('#offlinePauseBtn').addEventListener('click', offlinePauseToggle);
  $('#offlineResumeBtn').addEventListener('click', offlineResume);
  $('#offlineRepairBtn').addEventListener('click', () => offlineRepair(S.offlineStageId || S.homeStageId));
  $('#deleteAllBtn').addEventListener('click', deleteAllOffline);
  const tabs = $('#offlineStageTabs');
  if (tabs) tabs.addEventListener('click', async e => {
    const b = e.target.closest('[data-ostage]'); if (!b) return;
    S.offlineStageId = b.dataset.ostage;
    OFFLINE.status = offlineStageStatus(S.offlineStageId) || null;
    offlineUpdateUI();
    await refreshOfflineStatus(S.offlineStageId);
  });
  $('#offlinePartsList').addEventListener('click', async e => {
    const rt = e.target.closest('[data-oretry]');
    if (rt) { const part = Number(rt.dataset.oretry); const sid = rt.dataset.ostage || S.offlineStageId || S.homeStageId; const snum = stageNumOf(sid); const en = OFFLINE.queue.find(x => x.part === part && entryStageId(x) === snum); if (en) { en.state = 'pending'; en.error = ''; } OFFLINE.paused = false; offlineSave(); offlineUpdateUI(); offlineProcess(); return; }
    const b = e.target.closest('[data-odl]'); if (!b) return;
    const part = Number(b.dataset.odl);
    const sid = b.dataset.ostage || S.offlineStageId || S.homeStageId;
    const s = offlineStageStatus(sid);
    const stt = s && s.parts && s.parts[part];
    if (stt && stt.complete) deletePart(part, sid); else enqueuePart(part, sid);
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
  ['#practiceSettingsPanel', '#recordsPanel', '#offlinePanel', '#diagPanel', '#radioSettingsPanel', '#shortcutHelp', '#stageSheet', '#courseSwitcher'].forEach(sel => {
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
      radio: { scope: R.scopeId, diffFilter: R.diffFilter, idx: R.idx, playing: R.playing, mode: R.mode, method: R.method, pause: R.pause, rate: R.rate, total: R.items.length, sessionActive: R.sessionStarted, currentId: (radioCurrentItem() || {}).id || null, currentPart: (radioCurrentItem() || {}).part || null, emptyPrompt: R.emptyPrompt, showResume: R.showResume, showEn: R.showEn, showZh: R.showZh, immersive: R.immersive, resume: currentRadioSavedState() },
      dict: { open: D.open, idx: D.idx, done: D.done, sel: D.sel, plays: D.plays, session: D.session ? { words: D.session.words, filled: D.session.filled, keys: D.session.keys } : null },
      offline: OFFLINE.status, busy: OFFLINE.running,
      offlineQueue: OFFLINE.queue.map(x => ({ part: x.part, stageId: x.stageId || 1, partKey: x.partKey, state: x.state, error: x.error, done: x.done, total: x.total })),
      offlinePaused: OFFLINE.paused,
      ui: { size: S.ui.size, theme: S.ui.theme },
      lastAudioPath,
      lastRadioPath,
      audio: { paused: audio.paused, currentTime: audio.currentTime, playbackRate: audio.playbackRate, preservesPitch: audio.preservesPitch, readyState: audio.readyState, src: audio.src ? audio.src.split('/').slice(-3).join('/') : '', path: lastAudioPath },
      radioAudio: { paused: radioAudio.paused, currentTime: radioAudio.currentTime, playbackRate: radioAudio.playbackRate, preservesPitch: radioAudio.preservesPitch, src: radioAudio.src ? radioAudio.src.split('/').slice(-3).join('/') : '', path: lastRadioPath, error: radioAudio.error ? radioAudio.error.code : null },
      scopes: Object.fromEntries(Object.keys(S.scopes).map(k => [k, S.scopes[k].length])),
      homeStageId: S.homeStageId,
      stages: ((S.stageSummaries && S.stageSummaries.length) ? S.stageSummaries : S.stages.map(st => ({ stageId: st.stageId, stageName: st.stageName, total: st.stats.total, aOnly: st.stats.aOnly, bOnly: st.stats.bOnly, parts: st.parts.length, courseVersion: st.courseVersion, indexVersion: st.indexVersion }))).map(x => ({ stageId: x.stageId, stageName: x.stageName, total: x.total, aOnly: x.aOnly, bOnly: x.bOnly, parts: x.parts, courseVersion: x.courseVersion, indexVersion: x.indexVersion })),
      courseVersion: homeStage() ? homeStage().courseVersion : null,
      indexVersion: homeStage() ? homeStage().indexVersion : null,
      stats: homeStage() ? homeStage().stats : null,
    }),
    getRecords: allRecords,
    diagnose: collectDiagnostics,
    setOfflineMatchTimeout: (ms) => { OFFLINE.matchTimeoutMs = Math.max(50, Number(ms) || 12000); },
    setOfflineTimeouts: (o) => { o = o || {}; if (o.match != null) OFFLINE.matchTimeoutMs = Math.max(50, Number(o.match)); if (o.open != null) OFFLINE.openTimeoutMs = Math.max(50, Number(o.open)); if (o.put != null) OFFLINE.putTimeoutMs = Math.max(50, Number(o.put)); },
    buildBackup,
    parseLegacy: (payload) => CoreLogic.previewLegacyMigration(payload, S.legacyMap),
    showLegacyPreview,
    openPractice, openCatalog, openRadio, loadRadioScope, openParts,
    downloadPart: enqueuePart, downloadAll: enqueueAll, deletePart, deleteAllOffline, refreshOfflineStatus,
    enqueuePart, enqueueAll, offlinePauseToggle, offlineResume, offlineRepair,
    renderHome, radioRender, closeAllPanels, closeRadio, setHomeStage,
    radioSet: async (scopeId, diffFilter, idx, method) => {
      if (!S.scopes[scopeId]) {
        const sid = scopeId === 'all' ? null : scopeStageId(scopeId);
        try { if (scopeId === 'all') await ensureAllStagesLoaded(); else if (sid) { await ensureStageLoaded(sid); radioPopulateScopes(); } }
        catch (e) { return false; }
      }
      if (!S.scopes[scopeId]) return false;
      if (RADIO_METHOD_NAMES[method]) R.method = method;
      R.scopeId = scopeId;
      R.diffFilter = ['all','none','easy','normal','hard'].indexOf(diffFilter) >= 0 ? diffFilter : 'all';
      R.allItems = buildRadioBaseItems(scopeId);
      R.items = R.allItems.filter(radioMatches);
      R.idx = Math.max(0, Math.min(R.items.length - 1, Number(idx) || 0));
      R.emptyPrompt = !R.items.length;
      R.showResume = false; R.sessionStarted = true;
      radioRender();
      return true;
    },
  };
}

/* ---------- 多阶段首页切换 ---------- */
function renderStageSheet() {
  const el = $('#stageSheetList'); if (!el) return;
  const list = (S.stageSummaries && S.stageSummaries.length) ? S.stageSummaries : S.stages.map(st => ({ stageId: st.stageId, stageName: st.stageName, parts: st.parts.length, total: st.stats.total, aOnly: st.stats.aOnly, bOnly: st.stats.bOnly, courseVersion: st.courseVersion, indexVersion: st.indexVersion }));
  el.innerHTML = list.slice().sort((a, b) => stageNumOf(a.stageId) - stageNumOf(b.stageId)).map(st => {
    const on = st.stageId === S.homeStageId;
    return `<button class="sheet-row stage-option" data-pickstage="${st.stageId}" style="width:100%;text-align:left;min-height:58px;background:${on ? 'var(--primary-soft)' : 'transparent'};border-radius:14px;padding:0 12px">
      <span><span style="font-weight:700;font-size:15px">${escapeHtml(st.stageName)} <span class="note">${st.parts} 个部分</span></span><br><span class="note">${Number(st.total).toLocaleString()} 条 · 速练 ${st.aOnly} · 精练 ${st.bOnly} · 已收录</span></span>
      <span class="sheet-done" style="padding:0">${on ? '✓' : '›'}</span></button>`;
  }).join('');
}
async function setHomeStage(stageId, opts) {
  let st = stageById(stageId);
  if (!st) {
    try { await withLoadNotice('正在加载阶段课程…', () => ensureStageLoaded(stageId)); st = stageById(stageId); }
    catch (e) { toast('加载失败：' + (e.message || e)); return; }
  }
  if (!st) return;
  S.homeStageId = st.stageId; S.stage = st; S.offlineStageId = st.stageId;
  writeJsonLS(LS_HOME_STAGE, st.stageId);
  const ss = $('#stageSheet'); if (ss) ss.hidden = true;
  partsQuery = '';
  const ps = $('#partsSearch'); if (ps) ps.value = '';
  if (S.view === 'home') setView('home');
  else if (S.view === 'parts') setView('parts');
  else { renderHome(); refreshOfflineStatus().catch(() => {}); }
  if (opts && opts.toast) toast(`已切换到${st.stageName}`);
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
    const hs = homeStage();
    if (last) openPractice(last.scopeId, last.id); else openPractice(moduleScopeFor(hs ? hs.stageId : 'stage1', 'B'));
  });
  $('#openCatalogBtn').addEventListener('click', openParts);
  $('#enterA').addEventListener('click', () => { const hs = homeStage(); openPractice(moduleScopeFor(hs ? hs.stageId : 'stage1', 'A')); });
  $('#enterB').addEventListener('click', () => { const hs = homeStage(); openPractice(moduleScopeFor(hs ? hs.stageId : 'stage1', 'B')); });
  const es = $('#enterSamples'); if (es) es.addEventListener('click', () => openPractice('samples'));
  const sb = $('#shortcutBtn'); if (sb) sb.addEventListener('click', () => toggleShortcutHelp());
  const sc = $('#shortcutClose'); if (sc) sc.addEventListener('click', () => toggleShortcutHelp(false));
  const sh = $('#shortcutHelp'); if (sh) sh.addEventListener('click', e => { if (e.target.id === 'shortcutHelp') toggleShortcutHelp(false); });
  const hp = $('#homeStagePill'); if (hp) hp.addEventListener('click', () => { closeAllPanels(); renderStageSheet(); $('#stageSheet').hidden = false; });
  const cs = $('#closeStageSheet'); if (cs) cs.addEventListener('click', () => { $('#stageSheet').hidden = true; });
  const sts = $('#stageSheet'); if (sts) sts.addEventListener('click', e => {
    if (e.target.id === 'stageSheet') { $('#stageSheet').hidden = true; return; }
    const b = e.target.closest('[data-pickstage]'); if (b) setHomeStage(b.dataset.pickstage, { toast: true });
  });
  bindPartsEvents();
  bindCatalogEvents();
  bindPracticeEvents();
  bindRecordEvents();
  bindDictEvents();
  bindRadioEvents();
  bindOfflineEvents();
  bindDiagEvents();
  loadPracticeRate();
  try {
    const [summaries, resources, samples, storedRecords] = await Promise.all([
      loadJson('data/stages_summary.json').catch(() => []),
      loadJson('data/resources.json'),
      loadJson('data/samples.json'),
      storeAll().catch(() => []),
    ]);
    S.stageSummaries = Array.isArray(summaries) ? summaries : [];
    S.resources = { schema: resources.schema, resourceVersion: resources.resourceVersion, voiceConfig: resources.voiceConfig,
      resources: Object.assign({}, resources.resources || {}) };
    S.resourceTablesLoaded['data/resources.json'] = true;
    S.samples = samples;
    S.stageMap = {}; S.stages = []; S.scopes = {}; S.stageLoadPromises = {}; S.resourceLoadPromises = {};
    const savedStage = readJsonLS(LS_HOME_STAGE, 'stage1');
    S.homeStageId = 'stage1'; S.catalogStageId = 'stage1'; S.offlineStageId = 'stage1';
    const stage1 = await ensureStageLoaded('stage1');
    S.stage = stage1;
    S.legacyMap = stage1.legacyMap || {};
    (storedRecords || []).forEach(r => { if (r && r.id) { RECORDS_MAP[r.id] = r; MEM[r.id] = r; } });
    const es = $('#enterSamples'); if (es) es.hidden = (S.stageSummaries.length || 1) > 1;
    offlineLoad();
    applyUiToScreen();
    exposeDebug();
    setView('home');
    refreshOfflineStatus('stage1').catch(() => {});
    updateVersionMeta();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(() => { updateVersionMeta(); return navigator.serviceWorker.getRegistration(); })
        .then(reg => { try { if (reg) reg.update(); } catch (e) {} }).catch(() => {});
      navigator.serviceWorker.addEventListener('controllerchange', () => updateVersionMeta());
    }
    const bootOv = $('#bootOverlay'); if (bootOv) bootOv.classList.add('hidden');
    document.documentElement.dataset.ready = '1';
    // 保留上次首页阶段：后台加载对应阶段数据，加载完成后若仍停留在首页再切回
    if (savedStage && savedStage !== 'stage1') {
      ensureStageLoaded(savedStage).then(() => {
        if (S.view === 'home' && S.homeStageId === 'stage1' && $('#stageSheet').hidden) setHomeStage(savedStage);
      }).catch(() => {});
    }
  } catch (e) {
    const ov = $('#bootOverlay');
    if (ov) {
      ov.classList.remove('hidden');
      ov.innerHTML = '<div class="boot-card">加载课程数据失败<div class="boot-sub">' + escapeHtml(e.message || e) + '<br>请检查网络后重试</div><button type="button" id="bootRetryBtn">重新加载</button></div>';
      const btn = $('#bootRetryBtn'); if (btn) btn.addEventListener('click', () => location.reload());
    } else {
      document.body.innerHTML = '<p style="padding:24px">加载课程数据失败：' + escapeHtml(e.message || e) + '。请检查网络后重新加载。</p>';
    }
  }
}
boot();
})();
