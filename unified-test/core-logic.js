/* M1 统一应用纯逻辑：范围/检索/备份/旧记录迁移预览（不碰 DOM/存储），浏览器与 Node 测试共用。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CoreLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function sortItems(items) {
    return (items || []).slice().sort(function (a, b) {
      return (a.part - b.part) || ((a.order || 0) - (b.order || 0)) || String(a.id).localeCompare(String(b.id));
    });
  }

  function buildScopeLists(stage, samples) {
    var items = sortItems(stage && stage.items || []);
    var sItems = sortItems(samples && samples.items || []);
    var sid = (stage && stage.stageId) || 'stage1';
    var prefix = sid === 'stage1' ? '' : sid + '-';
    var lists = {};
    lists[prefix ? sid : 'stage1'] = items;
    lists[prefix + 'moduleA'] = items.filter(function (x) { return x.module === 'A' || x.module === 'AB'; });
    lists[prefix + 'moduleB'] = items.filter(function (x) { return x.module === 'B' || x.module === 'AB'; });
    (stage && stage.parts || []).forEach(function (p) {
      var partItems = items.filter(function (x) { return x.part === p.part; });
      lists[prefix + 'part-' + p.part] = partItems;
      lists[prefix + 'part-' + p.part + '-A'] = partItems.filter(function (x) { return x.module === 'A' || x.module === 'AB'; });
      lists[prefix + 'part-' + p.part + '-B'] = partItems.filter(function (x) { return x.module === 'B' || x.module === 'AB'; });
    });
    if (samples) lists.samples = sItems;
    return lists;
  }

  var STAGE_NAMES = { stage1: '第一阶段', stage2: '第二阶段', stage3: '第三阶段', stage4: '第四阶段', stage5: '第五阶段', stage6: '第六阶段', stage7: '第七阶段', stage8: '第八阶段' };
  var SCOPE_META = {
    all: { label: '全部阶段', short: '全部阶段', kind: 'all' },
    stage1: { label: '整个第一阶段', short: '第一阶段', kind: 'all' },
    moduleA: { label: '英语速练 A', short: '速练 A', kind: 'practice' },
    moduleB: { label: '英语精练 B', short: '精练 B', kind: 'practice' },
    samples: { label: '阶段 2/3 只读验收样本', short: '验收样本', kind: 'samples' }
  };

  function stageIdOfScope(scopeId) {
    var s = scopeId || '';
    var m = /^(stage[1-8])(?:-|$)/.exec(s);
    if (m) return m[1];
    if (s === 'all' || s === 'samples') return null;
    return 'stage1';
  }

  function scopeLabel(scopeId, parts, stageNames) {
    if (SCOPE_META[scopeId]) return SCOPE_META[scopeId].label;
    var sm = /^(stage[1-8])-(.+)$/.exec(scopeId || '');
    if (sm) {
      var names = stageNames || STAGE_NAMES;
      var sn = (sm[1] === 'stage1' && (!parts || !parts.length)) ? '' : ((names && names[sm[1]]) || STAGE_NAMES[sm[1]] || sm[1]);
      if (sm[2] === 'moduleA') return sn + ' · 英语速练 A';
      if (sm[2] === 'moduleB') return sn + ' · 英语精练 B';
      var inner = scopeLabel(sm[2], parts, names);
      return sn ? (sn + ' · ' + inner) : inner;
    }
    if (/^stage[1-8]$/.test(scopeId || '')) {
      var names2 = stageNames || STAGE_NAMES;
      var nm = (names2 && names2[scopeId]) || STAGE_NAMES[scopeId] || scopeId;
      return '整个' + nm;
    }
    var m = /^part-(\d+)(?:-([AB]))?$/.exec(scopeId || '');
    if (m) {
      var n = Number(m[1]);
      var p = (parts || []).find(function (x) { return x.part === n; });
      var title = p ? ('第' + n + '部分 · ' + p.title) : ('第' + n + '部分');
      if (m[2] === 'A') return title + ' · 速练';
      if (m[2] === 'B') return title + ' · 精练';
      return title;
    }
    return scopeId || '';
  }

  function filterCatalog(items, opts) {
    opts = opts || {};
    var mod = opts.module || 'all';
    var q = String(opts.query || '').trim().toLowerCase();
    return (items || []).filter(function (x) {
      if (mod === 'A' && !(x.module === 'A' || x.module === 'AB')) return false;
      if (mod === 'B' && !(x.module === 'B' || x.module === 'AB')) return false;
      if (q) {
        var hay = (String(x.text || '') + ' ' + String(x.zh || '') + ' ' + String(x.id || '')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function exportBackup(records, progress, radioStates, meta) {
    return {
      schema: 'm1-unified-backup-v1',
      app: 'english-unified-m1',
      version: 1,
      exportedAt: new Date().toISOString(),
      meta: meta || {},
      records: (records || []).slice(),
      progress: progress || {},
      radioStates: radioStates || {}
    };
  }

  function normalizeRecord(r) {
    if (!r || typeof r !== 'object' || !r.id) return null;
    return {
      id: String(r.id),
      text: r.text == null ? '' : String(r.text),
      zh: r.zh == null ? '' : String(r.zh),
      listen: r.listen || null,
      listenIndependent: typeof r.listenIndependent === 'boolean' ? r.listenIndependent : null,
      hints: Array.isArray(r.hints) ? r.hints.slice() : [],
      visibleHints: Array.isArray(r.visibleHints) ? r.visibleHints.slice() : [],
      retest: r.retest || null,
      speak: r.speak || null,
      plays: Number(r.plays) || 0,
      difficulty: (r.difficulty === 'easy' || r.difficulty === 'normal' || r.difficulty === 'hard') ? r.difficulty : null,
      updatedAt: r.updatedAt || new Date().toISOString(),
      migratedFrom: r.migratedFrom || undefined
    };
  }

  function parseBackupImport(obj) {
    // 支持 v1 备份包，或旧版数组（记录数组）
    var out = { records: [], progress: {}, radioStates: {}, schema: '', skipped: 0 };
    if (Array.isArray(obj)) {
      obj.forEach(function (r) {
        var n = normalizeRecord(r);
        if (n) out.records.push(n); else out.skipped++;
      });
      out.schema = 'legacy-record-array';
      return out;
    }
    if (!obj || typeof obj !== 'object') throw new Error('备份格式不正确');
    out.schema = obj.schema || 'unknown';
    var arr = Array.isArray(obj.records) ? obj.records : [];
    arr.forEach(function (r) {
      var n = normalizeRecord(r);
      if (n) out.records.push(n); else out.skipped++;
    });
    if (obj.progress && typeof obj.progress === 'object' && !Array.isArray(obj.progress)) out.progress = obj.progress;
    if (obj.radioStates && typeof obj.radioStates === 'object' && !Array.isArray(obj.radioStates)) out.radioStates = obj.radioStates;
    if (!out.records.length && !Object.keys(out.progress).length && !Object.keys(out.radioStates).length && !Array.isArray(obj.records)) {
      throw new Error('没有找到 records / progress / radioStates');
    }
    return out;
  }

  function parseLegacyPayload(payload) {
    // 接受：对象 { elp_marks_v1:[...], elpv_marks_v1:[...], elp_settings_v1:{}, ... }、{marks:[...]}、原始数组
    var marks = [], settings = {}, sourceKeys = [];
    if (Array.isArray(payload)) {
      marks = payload.slice();
      sourceKeys.push('array');
    } else if (payload && typeof payload === 'object') {
      ['elp_marks_v1', 'elpv_marks_v1'].forEach(function (k) {
        if (Array.isArray(payload[k])) { marks = marks.concat(payload[k]); sourceKeys.push(k); }
      });
      ['elp_settings_v1', 'elpv_settings_v1'].forEach(function (k) {
        if (payload[k] && typeof payload[k] === 'object' && !Array.isArray(payload[k])) { settings[k] = payload[k]; sourceKeys.push(k); }
      });
      if (Array.isArray(payload.marks)) { marks = marks.concat(payload.marks); sourceKeys.push('marks'); }
    }
    var seen = {}, uniq = [];
    marks.forEach(function (id) {
      var s = String(id == null ? '' : id);
      if (!s || seen[s]) return;
      seen[s] = true; uniq.push(s);
    });
    return { sourceKeys: sourceKeys, marks: uniq, settings: settings };
  }

  function previewLegacyMigration(payload, legacyMap) {
    var parsed = parseLegacyPayload(payload);
    legacyMap = legacyMap || {};
    var rows = parsed.marks.map(function (id) {
      var mapped = Array.isArray(legacyMap[id]) ? legacyMap[id].slice() : [];
      return { oldId: id, mappedNewIds: mapped, matched: mapped.length > 0 };
    });
    var matched = rows.filter(function (r) { return r.matched; });
    var unmatched = rows.filter(function (r) { return !r.matched; });
    var mappedNewIds = {};
    matched.forEach(function (r) { r.mappedNewIds.forEach(function (n) { mappedNewIds[n] = true; }); });
    return {
      sourceKeys: parsed.sourceKeys,
      settingsKeys: Object.keys(parsed.settings),
      settings: parsed.settings,
      totalMarks: parsed.marks.length,
      matchedMarks: matched.length,
      unmatchedMarks: unmatched.length,
      mappedNewIdCount: Object.keys(mappedNewIds).length,
      rows: rows,
      previewOnly: true
    };
  }

  function buildResourceUrl(resources, resId) {
    var r = resources && resources[resId];
    return r && r.file ? r.file : '';
  }

  return {
    sortItems: sortItems,
    buildScopeLists: buildScopeLists,
    scopeLabel: scopeLabel,
    stageIdOfScope: stageIdOfScope,
    filterCatalog: filterCatalog,
    formatBytes: formatBytes,
    exportBackup: exportBackup,
    parseBackupImport: parseBackupImport,
    parseLegacyPayload: parseLegacyPayload,
    previewLegacyMigration: previewLegacyMigration,
    buildResourceUrl: buildResourceUrl
  };
});
