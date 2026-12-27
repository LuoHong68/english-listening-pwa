/* 运行：node radio-logic.test.js */
const RL = require('./radio-logic.js');
let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log(' FAIL ' + name + '\n       got  ' + g + '\n       want ' + w); }
}
function st(o) {
  return Object.assign({ unit: 'seq', idx: 0, round: 1, groupStart: 0, groupRounds: 1,
    afterGroup: 'next', loop: false, sessionActive: true }, o);
}
// 模拟整段播放，记录每句序号，遇到 done 停止
function run(s, n, maxSteps) {
  const out = []; let cur = Object.assign({}, s);
  for (let i = 0; i < (maxSteps || 500); i++) {
    out.push(cur.idx + 1);
    const r = RL.advance(cur, n);
    if (r.done) return { seq: out, done: r.done, at: r.idx + 1 };
    cur = Object.assign(cur, { idx: r.idx, round: r.round });
  }
  return { seq: out, done: 'max', at: cur.idx + 1 };
}

console.log('== 01 顺序播放 ==');
eq('顺序 5 句不循环', run(st({}), 5), { seq: [1,2,3,4,5], done: 'all_done', at: 5 });
eq('顺序 5 句循环', run(st({ loop: true }), 5, 12), { seq: [1,2,3,4,5,1,2,3,4,5,1,2], done: 'max', at: 3 });

console.log('== 02 单句 2 遍（5 句，全部循环） ==');
eq('单句×2 组后下一组 + 全部循环', run(st({ unit: 'one', groupRounds: 2, afterGroup: 'next', loop: true }), 5, 12),
  { seq: [1,1,2,2,3,3,4,4,5,5,1,1], done: 'max', at: 2 });

console.log('== 03 5 句×2 遍（5 句）==');
eq('5句×2 + 停止', run(st({ unit: 'five', groupRounds: 2, afterGroup: 'stop' }), 5),
  { seq: [1,2,3,4,5,1,2,3,4,5], done: 'group_done', at: 1 });
eq('5句×2 + 自动下一组 + 不循环（只有一组）', run(st({ unit: 'five', groupRounds: 2, afterGroup: 'next', loop: false }), 5),
  { seq: [1,2,3,4,5,1,2,3,4,5], done: 'all_done', at: 1 });

console.log('== 04 13 句多组：5句一组×2遍，末组 3 句 ==');
eq('13句 5句×2 + 自动下一组 + 停止',
  run(st({ unit: 'five', groupRounds: 2, afterGroup: 'next', loop: false }), 13),
  { seq: [1,2,3,4,5,1,2,3,4,5, 6,7,8,9,10,6,7,8,9,10, 11,12,13,11,12,13],
    done: 'all_done', at: 11 });
eq('13句 5句×1 + 全部循环',
  run(st({ unit: 'five', groupRounds: 1, afterGroup: 'next', loop: true }), 13, 15),
  { seq: [1,2,3,4,5,6,7,8,9,10,11,12,13,1,2], done: 'max', at: 3 });

console.log('== 05 每组无限 ==');
eq('5句 无限 + 组后停止（无限应优先）',
  run(st({ unit: 'five', groupRounds: Infinity, afterGroup: 'stop', loop: false }), 13, 8),
  { seq: [1,2,3,4,5,1,2,3], done: 'max', at: 4 });
eq('单句 无限（5 句）',
  run(st({ unit: 'one', groupRounds: Infinity, afterGroup: 'stop' }), 5, 6),
  { seq: [1,1,1,1,1,1], done: 'max', at: 1 });

console.log('== 06 从第 3 句开始分组（23 句，5句一组） ==');
// 范围起点=3（1-based 第3句）：组为 3-7, 8-12, 13-17, 18-22, 23
eq('从第3句起 5句×1 不循环',
  run(st({ unit: 'five', groupStart: 2, idx: 2, groupRounds: 1, afterGroup: 'next', loop: false }), 23),
  { seq: [3,4,5,6,7, 8,9,10,11,12, 13,14,15,16,17, 18,19,20,21,22, 23], done: 'all_done', at: 23 });
const g = (i, s) => RL.groupAt(23, 'five', 2, i);
eq('从第3句起 组边界', [g(2), g(6), g(7), g(14), g(22)], [[2,6],[2,6],[7,11],[12,16],[22,22]]);

console.log('== 07 手动上一组/下一组 ==');
const s2 = st({ unit: 'five', groupStart: 0, idx: 7, round: 2, groupRounds: 3, afterGroup: 'next', loop: false });
eq('下一组：6-10 的第8句第2遍 → 第11句第1遍', RL.jumpGroup(s2, 13, 1), { idx: 10, round: 1 });
eq('上一组：6-10 的第8句第2遍 → 第1句第1遍', RL.jumpGroup(s2, 13, -1), { idx: 0, round: 1 });
eq('最后一组点下一组（不循环）停留本组首句', RL.jumpGroup(st({ unit: 'five', groupStart: 0, idx: 11, round: 2, sessionActive: true }), 13, 1),
  { idx: 10, round: 1 });
eq('第一组点上一组（不循环）停留本组首句', RL.jumpGroup(st({ unit: 'five', groupStart: 0, idx: 2, round: 2 }), 13, -1),
  { idx: 0, round: 1 });
eq('最后一组点下一组（循环）回到范围起点', RL.jumpGroup(st({ unit: 'five', groupStart: 0, idx: 11, round: 2, loop: true }), 13, 1),
  { idx: 0, round: 1 });

console.log('== 08 组内上一句/下一句 ==');
eq('组内下一句保持轮次', RL.moveSentence(st({ unit: 'five', groupStart: 0, idx: 2, round: 2 }), 13, 1), { idx: 3, round: 2 });
eq('组内上一句保持轮次', RL.moveSentence(st({ unit: 'five', groupStart: 0, idx: 2, round: 2 }), 13, -1), { idx: 1, round: 2 });
eq('跨组下一句 → 下一组第一句、轮次1', RL.moveSentence(st({ unit: 'five', groupStart: 0, idx: 4, round: 2 }), 13, 1), { idx: 5, round: 1 });
eq('跨组上一句 → 上一组第一句、轮次1', RL.moveSentence(st({ unit: 'five', groupStart: 0, idx: 5, round: 2 }), 13, -1), { idx: 0, round: 1 });
eq('单句模式下一句 → 下一句轮次1', RL.moveSentence(st({ unit: 'one', groupStart: 0, idx: 2, round: 3 }), 5, 1), { idx: 3, round: 1 });

console.log('== 09 未开始（sessionActive=false）时移动当前句 ==');
eq('未开始 下一组 → 当前+5 并成为新起点', RL.jumpGroup(st({ unit: 'five', sessionActive: false, idx: 0 }), 13, 1), { idx: 5, round: 1, groupStart: 5 });
eq('未开始 下一句 → 当前+1 并成为新起点', RL.moveSentence(st({ unit: 'five', sessionActive: false, idx: 2 }), 13, 1), { idx: 3, round: 1, groupStart: 3 });
eq('未开始 只有一组时点下一组 → 原地不动', RL.jumpGroup(st({ unit: 'five', sessionActive: false, idx: 0 }), 5, 1), { idx: 0, round: 1, groupStart: 0 });

console.log('== 10 单句 2 遍 自动下一组 不循环 ==');
eq('5句 单句×2 不循环',
  run(st({ unit: 'one', groupRounds: 2, afterGroup: 'next', loop: false }), 5),
  { seq: [1,1,2,2,3,3,4,4,5,5], done: 'all_done', at: 5 });

console.log('\nPASS ' + pass + '  FAIL ' + fail);
process.exit(fail ? 1 : 0);
