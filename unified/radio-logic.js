/* 随身听播放顺序的纯逻辑（不碰 DOM/音频），供 pilot.js 和自动化测试共用。
 * unit: 'seq' 顺序播放 | 'one' 单句一组 | 'five' 5句一组
 * groupRounds: 1 | 2 | 3 | Infinity
 * afterGroup: 'next' 自动下一组 | 'stop' 本组后停止
 * loop: 全部播完后从头循环
 * groupStart: 本次播放范围起点（也是第一个分组的起点）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RadioLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function rangeStart(n, groupStart) {
    n = Math.max(1, n | 0);
    return Math.max(0, Math.min(Number(groupStart) || 0, n - 1));
  }

  function groupSize(unit) { return unit === 'one' ? 1 : 5; }

  function groupAt(n, unit, groupStart, idx) {
    if (unit === 'seq') return [0, n - 1];
    if (unit === 'one') return [idx, idx];
    const start = rangeStart(n, groupStart);
    const i = Math.max(start, Math.min(n - 1, idx));
    const a = start + Math.floor((i - start) / 5) * 5;
    return [a, Math.min(n - 1, a + 4)];
  }

  function lastGroupStart(n, unit, groupStart) {
    const start = rangeStart(n, groupStart);
    const size = groupSize(unit);
    return start + Math.floor((n - 1 - start) / size) * size;
  }

  // 当前句播完后的下一步。返回 {idx, round, done}，done=null|'group_done'|'all_done'
  function advance(state, n) {
    const s = state || {};
    if (s.unit === 'seq') {
      if (s.idx < n - 1) return { idx: s.idx + 1, round: 1, done: null };
      if (s.loop) return { idx: 0, round: 1, done: null };
      return { idx: n - 1, round: 1, done: 'all_done' };
    }
    const size = groupSize(s.unit);
    const g = groupAt(n, s.unit, s.groupStart, s.idx);
    const gA = g[0], gB = g[1];
    const round = Math.max(1, Number(s.round) || 1);
    if (s.idx < gB) return { idx: s.idx + 1, round: round, done: null };
    if (s.groupRounds === Infinity || round < s.groupRounds) {
      return { idx: gA, round: round + 1, done: null };
    }
    if (s.afterGroup === 'stop') return { idx: gA, round: round, done: 'group_done' };
    if (gA + size >= n) {
      if (s.loop) return { idx: rangeStart(n, s.groupStart), round: 1, done: null };
      return { idx: gA, round: round, done: 'all_done' };
    }
    return { idx: gA + size, round: 1, done: null };
  }

  // 上一句/下一句。返回 {idx, round, groupStart?}
  function moveSentence(state, n, d) {
    const s = state || {};
    if (s.unit === 'seq') {
      return { idx: Math.max(0, Math.min(n - 1, s.idx + d)), round: 1 };
    }
    if (!s.sessionActive) {
      const ni = Math.max(0, Math.min(n - 1, s.idx + d));
      return { idx: ni, round: 1, groupStart: ni };
    }
    const size = groupSize(s.unit);
    const g = groupAt(n, s.unit, s.groupStart, s.idx);
    const gA = g[0], gB = g[1];
    const ni = s.idx + d;
    const round = Math.max(1, Number(s.round) || 1);
    if (ni < gA) {
      let pa = gA - size;
      if (pa < rangeStart(n, s.groupStart)) pa = s.loop ? lastGroupStart(n, s.unit, s.groupStart) : gA;
      return { idx: pa, round: pa === gA ? round : 1 };
    }
    if (ni > gB) {
      let na = gA + size;
      if (na >= n) na = s.loop ? rangeStart(n, s.groupStart) : gA;
      return { idx: na, round: na === gA ? round : 1 };
    }
    return { idx: ni, round: round };
  }

  // 上一组/下一组：总是从目标组第 1 句、第 1 遍开始
  function jumpGroup(state, n, d) {
    const s = state || {};
    if (s.unit === 'seq') return { idx: s.idx, round: 1 };
    const size = groupSize(s.unit);
    if (!s.sessionActive) {
      const ni = s.idx + d * size;
      if (ni < 0 || ni >= n) return { idx: s.idx, round: 1, groupStart: s.idx };
      return { idx: ni, round: 1, groupStart: ni };
    }
    const gA = groupAt(n, s.unit, s.groupStart, s.idx)[0];
    let ta = gA + d * size;
    if (ta < rangeStart(n, s.groupStart)) ta = s.loop ? lastGroupStart(n, s.unit, s.groupStart) : gA;
    if (ta >= n) ta = s.loop ? rangeStart(n, s.groupStart) : gA;
    return { idx: ta, round: 1 };
  }

  return {
    rangeStart: rangeStart,
    groupAt: groupAt,
    lastGroupStart: lastGroupStart,
    advance: advance,
    moveSentence: moveSentence,
    jumpGroup: jumpGroup
  };
});
