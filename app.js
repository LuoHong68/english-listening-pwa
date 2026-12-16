(() => {
'use strict';

const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 本地存储 ---------- */
const LS_SET = 'elp_settings_v1', LS_MARK = 'elp_marks_v1';
const DEFAULTS = { accent: 'us', rate: 1, repeat: 1, pause: 2, theme: 'auto' };
function safeParse(s, d) { try { const v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } }
let settings = Object.assign({}, DEFAULTS, safeParse(localStorage.getItem(LS_SET), {}));
let marks = new Set(safeParse(localStorage.getItem(LS_MARK), []));
function saveSettings() { try { localStorage.setItem(LS_SET, JSON.stringify(settings)); } catch (e) {} }
function saveMarks() { try { localStorage.setItem(LS_MARK, JSON.stringify([...marks])); } catch (e) {} }
function applyTheme() {
  if (settings.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', settings.theme);
}

/* ---------- 状态 ---------- */
let allItems = [];
let markedOnly = false;
const P = { list: [], idx: 0, mode: 'blind', revealed: false, loop: false, chain: false, playing: false, title: '' };
let repsLeft = 0, pauseTimer = null;
const audio = new Audio();
audio.preload = 'auto';

/* ---------- 工具 ---------- */
function groupBySection(items) {
  const stages = [], smap = new Map();
  items.forEach(it => {
    let st = smap.get(it.stage);
    if (!st) { st = { name: it.stage, sections: [], secMap: new Map() }; smap.set(it.stage, st); stages.push(st); }
    let sec = st.secMap.get(it.section);
    if (!sec) { sec = { name: it.section, items: [] }; st.secMap.set(it.section, sec); st.sections.push(sec); }
    sec.items.push(it);
  });
  return stages;
}

/* ---------- 首页 ---------- */
function renderHome() {
  $('#markedCount').textContent = marks.size;
  $('#markedBtn').classList.toggle('on', markedOnly);
  const wrap = $('#stageList');
  wrap.innerHTML = '';

  if (markedOnly) {
    const list = allItems.filter(it => marks.has(it.id));
    if (!list.length) {
      wrap.innerHTML = '<div class="empty">还没有标记「没听懂」的内容。<br>在练习页点「没听懂」就会记在这里。<br><br><button class="pill" id="backAllBtn">查看全部内容</button></div>';
      const back = document.getElementById('backAllBtn');
      if (back) back.addEventListener('click', () => { markedOnly = false; renderHome(); });
      return;
    }
    const b = document.createElement('button');
    b.className = 'section-btn';
    b.innerHTML = `<span>只练没听懂的内容</span><span class="cnt">${list.length} 条</span>`;
    b.addEventListener('click', () => openPractice(list, '没听懂的内容'));
    wrap.appendChild(b);
    return;
  }

  const stages = groupBySection(allItems);
  if (!stages.length) { wrap.innerHTML = '<div class="empty">没有数据，请先运行 generate_audio.py 生成 data.json</div>'; return; }
  stages.forEach(st => {
    const g = document.createElement('div'); g.className = 'stage-group';
    const h = document.createElement('div'); h.className = 'stage-title'; h.textContent = st.name;
    g.appendChild(h);
    st.sections.forEach(sec => {
      const b = document.createElement('button'); b.className = 'section-btn';
      b.innerHTML = `<span>${esc(sec.name)}</span><span class="cnt">${sec.items.length} 条</span>`;
      b.addEventListener('click', () => openPractice(sec.items, sec.name));
      g.appendChild(b);
    });
    wrap.appendChild(g);
  });
}

/* ---------- 练习 ---------- */
function showView(v) {
  $('#homeView').hidden = v !== 'home';
  $('#practiceView').hidden = v !== 'practice';
  $('#backBtn').classList.toggle('hidden', v === 'home');
  $('#topTitle').textContent = v === 'home' ? '英语听力训练' : (P.title || '练习');
}

function openPractice(list, title) {
  stopAudio();
  P.list = list; P.idx = 0; P.revealed = false; P.loop = false; P.chain = false; P.playing = false;
  P.title = title || '';
  showView('practice');
  renderItem();
}

function updatePlayBtn() { $('#playBtn').textContent = P.playing ? '❚❚ 暂停' : '▶ 播放'; }
function updateMarkBtn() {
  const it = P.list[P.idx]; if (!it) return;
  const m = marks.has(it.id);
  $('#markBtn').classList.toggle('on', m);
  $('#markBtn').textContent = m ? '已标记' : '没听懂';
}

function renderItem() {
  const it = P.list[P.idx]; if (!it) return;
  $('#secName').textContent = it.section || '';
  $('#progText').textContent = `${P.idx + 1} / ${P.list.length}`;
  $$('.mode-tab').forEach(t => t.classList.toggle('on', t.dataset.mode === P.mode));

  const card = $('#card'), hid = $('#cardHidden'), text = $('#cardText'), zh = $('#cardZh');

  if (P.mode === 'blind') {
    card.hidden = false; card.classList.add('revealable');
    hid.hidden = P.revealed; text.hidden = !P.revealed; zh.hidden = !P.revealed;
    text.textContent = it.text; zh.textContent = it.translation || '';
  } else {
    card.hidden = false; card.classList.remove('revealable');
    hid.hidden = true; text.hidden = false; zh.hidden = false;
    text.textContent = it.text; zh.textContent = it.translation || '';
  }

  $('#loopBtn').classList.toggle('on', P.loop);
  $('#chainBtn').classList.toggle('on', P.chain);
  updateMarkBtn();
  updatePlayBtn();
}

/* ---------- 音频 ---------- */
function playCurrent() {
  const it = P.list[P.idx]; if (!it) return;
  clearTimeout(pauseTimer);
  audio.pause();
  audio.src = `audio/${settings.accent}/${it.id}.mp3`;
  audio.playbackRate = Number(settings.rate);
  repsLeft = Math.max(1, Number(settings.repeat)) - 1;
  P.playing = true; updatePlayBtn();
  audio.play().catch(() => { P.playing = false; updatePlayBtn(); });
}
function stopAudio() {
  clearTimeout(pauseTimer);
  audio.pause();
  try { audio.currentTime = 0; } catch (e) {}
  P.playing = false; updatePlayBtn();
}
function togglePlay() { if (P.playing) stopAudio(); else playCurrent(); }

audio.addEventListener('ended', () => {
  if (P.loop) { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  if (repsLeft > 0) { repsLeft--; audio.currentTime = 0; audio.play().catch(() => {}); return; }
  P.playing = false; updatePlayBtn();
  if (P.chain) {
    if (P.idx < P.list.length - 1) {
      pauseTimer = setTimeout(() => {
        P.idx++; P.revealed = false; renderItem(); playCurrent();
      }, Number(settings.pause) * 1000);
    } else {
      P.chain = false; $('#chainBtn').classList.remove('on');
    }
  }
});

function goStep(d) {
  stopAudio();
  const n = P.list.length;
  P.idx = Math.min(n - 1, Math.max(0, P.idx + d));
  P.revealed = false;
  renderItem();
}

/* ---------- 设置面板 ---------- */
function openSettings() {
  $$('#setAccent button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.accent));
  $('#setRate').value = settings.rate;
  $('#rateVal').textContent = Number(settings.rate).toFixed(2) + 'x';
  $('#setPause').value = settings.pause;
  $('#pauseVal').textContent = Number(settings.pause).toFixed(1) + 's';
  $('#setRepeat').value = String(settings.repeat);
  $('#setTheme').value = settings.theme;
  $('#settingsMask').classList.remove('hidden');
}
function closeSettings() { $('#settingsMask').classList.add('hidden'); }

/* ---------- 事件 ---------- */
function bindEvents() {
  $('#backBtn').addEventListener('click', () => { stopAudio(); showView('home'); renderHome(); });
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', closeSettings);
  $('#settingsMask').addEventListener('click', e => { if (e.target.id === 'settingsMask') closeSettings(); });

  $('#markedBtn').addEventListener('click', () => { markedOnly = !markedOnly; renderHome(); });

  $$('.mode-tab').forEach(t => t.addEventListener('click', () => {
    if (P.mode === t.dataset.mode) return;
    stopAudio();
    P.mode = t.dataset.mode; P.revealed = false;
    renderItem();
  }));

  $('#card').addEventListener('click', () => {
    if (P.mode === 'blind' && !P.revealed) { P.revealed = true; renderItem(); }
  });

  $('#playBtn').addEventListener('click', togglePlay);
  $('#prevBtn').addEventListener('click', () => goStep(-1));
  $('#nextBtn').addEventListener('click', () => goStep(1));

  $('#loopBtn').addEventListener('click', () => {
    P.loop = !P.loop;
    $('#loopBtn').classList.toggle('on', P.loop);
  });
  $('#chainBtn').addEventListener('click', () => {
    P.chain = !P.chain;
    $('#chainBtn').classList.toggle('on', P.chain);
    if (P.chain && !P.playing) playCurrent();
  });
  $('#markBtn').addEventListener('click', () => {
    const it = P.list[P.idx]; if (!it) return;
    if (marks.has(it.id)) marks.delete(it.id); else marks.add(it.id);
    saveMarks();
    updateMarkBtn();
  });

  /* 设置项 */
  $$('#setAccent button').forEach(b => b.addEventListener('click', () => {
    settings.accent = b.dataset.v; saveSettings();
    $$('#setAccent button').forEach(x => x.classList.toggle('on', x === b));
    if (P.playing) playCurrent();
  }));
  $('#setRate').addEventListener('input', e => {
    settings.rate = Number(e.target.value); saveSettings();
    $('#rateVal').textContent = settings.rate.toFixed(2) + 'x';
    audio.playbackRate = settings.rate;
  });
  $('#setPause').addEventListener('input', e => {
    settings.pause = Number(e.target.value); saveSettings();
    $('#pauseVal').textContent = settings.pause.toFixed(1) + 's';
  });
  $('#setRepeat').addEventListener('change', e => { settings.repeat = Number(e.target.value); saveSettings(); });
  $('#setTheme').addEventListener('change', e => { settings.theme = e.target.value; applyTheme(); saveSettings(); });
}

/* ---------- 启动 ---------- */
async function boot() {
  applyTheme();
  bindEvents();
  try {
    const res = await fetch('data.json');
    allItems = await res.json();
  } catch (e) { allItems = []; }
  showView('home');
  renderHome();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();
})();
