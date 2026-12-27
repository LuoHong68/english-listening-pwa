/* 运行：node dictation-logic.test.js */
const DL = require('./dictation-logic.js');
let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; console.log('  ok  ' + name); }
  else { fail++; console.log(' FAIL ' + name + '\n       got  ' + g + '\n       want ' + w); }
}
function filledWords(s) { return s.filled.map((f, i) => f ? s.words[i] + ':' + f.source : '____'); }

console.log('== 分词 / 缩写 / 标点 ==');
eq('I want to buy some apples. => 6', DL.tokenize('I want to buy some apples.').length, 6);
eq("I'm happy. => 2", DL.tokenize("I'm happy.").length, 2);
eq("Don't worry. => 2", DL.tokenize("Don't worry.").length, 2);
eq("It's a beautiful day. => 4", DL.tokenize("It's a beautiful day.").length, 4);
eq("He's my brother. => 3", DL.tokenize("He's my brother.").length, 3);
eq("I don't know. => 3", DL.tokenize("I don't know.").length, 3);
eq('What time is it? => 4', DL.tokenize('What time is it?').length, 4);
eq('Hurry, get on! => 3', DL.tokenize('Hurry, get on!'), ['Hurry', 'get', 'on']);
eq('长句 25 词', DL.tokenize("If you walk north for two blocks, you'll find a subway station. You'll be able to get on a train to the museum from there.").length, 25);
eq('归一化：大小写/标点/弯撇号', [DL.normalizeWord('Apple'), DL.normalizeWord('apple.'), DL.normalizeWord('don’t'), DL.normalizeWord('(hello)'), DL.normalizeWord("I'm")],
  ['apple', 'apple', "don't", 'hello', "i'm"]);

eq('逐字母形式：you\'ll/can\'t/大写/标点', [DL.typingForm("you'll"), DL.typingForm("can't"), DL.typingForm('Hurry,'), DL.typingForm('T-shirt')],
  ['youll', 'cant', 'hurry', 'tshirt']);
let s2 = DL.createSession("You'll see don't stop.");
eq("省略撇号也可匹配：youll / dont", [DL.processInput(s2, 'youll').matched.map(x => x.index), DL.processInput(s2, 'dont').matched.map(x => x.index)], [[0], [2]]);
eq("带撇号也可匹配：you'll", DL.processInput(DL.createSession("You'll see."), "you'll").matched.map(x => x.index), [0]);

console.log('== 语块分行 ==');
eq('试点长句 chunks 分成 4 行', DL.chunkRanges(["If you walk north for two blocks,", "you'll find a subway station.", "You'll be able to get on a train", 'to the museum from there.'], DL.tokenize("If you walk north for two blocks, you'll find a subway station. You'll be able to get on a train to the museum from there.")),
  [[0, 7], [7, 12], [12, 20], [20, 25]]);
eq('无 chunks 整句一行', DL.chunkRanges([], DL.tokenize('I want to buy some apples.')), [[0, 6]]);
eq('chunks 不吻合退回整句一行', DL.chunkRanges(['I want', 'to buy'], DL.tokenize('I want to buy some apples.')), [[0, 6]]);

console.log('== 任意顺序填写 ==');
let s = DL.createSession('I want to buy some apples.', ['I want to', 'buy some apples.']);
eq('初始 6 空', DL.stats(s), { total: 6, self: 0, hint: 0, answer: 0, unfilled: 6, filled: 0 });
let r = DL.processInput(s, 'apples');
eq('先输入 apples 落到第 6 位', [r.matched.map(x => x.index), r.unmatched], [[5], []]);
r = DL.processInput(s, 'want');
eq('再输入 want 落到第 2 位', [r.matched.map(x => x.index), filledWords(s)], [[1], ['____', 'want:self', '____', '____', '____', 'apples:self']]);
eq('多词输入 "I buy some"', [DL.processInput(s, 'I buy some').matched.map(x => x.index), DL.stats(s).self], [[0, 3, 4], 5]);
eq('大小写/标点忽略：To.', (DL.processInput(s, 'To.').matched.map(x => x.index)), [2]);
eq('完成', [DL.isComplete(s), DL.stats(s)], [true, { total: 6, self: 6, hint: 0, answer: 0, unfilled: 0, filled: 6 }]);

console.log('== 错误输入 / 严格匹配 ==');
s = DL.createSession('I want to buy some apples.');
r = DL.processInput(s, 'apple');
eq('apple 不能匹配 apples', [r.matched.length, r.unmatched, DL.stats(s).unfilled], [0, ['apple'], 6]);
r = DL.processInput(s, 'buyed');
eq('拼错不匹配', [r.matched.length, r.unmatched], [0, ['buyed']]);
s = DL.createSession("I don't know.");
eq("don't 匹配，do not 不匹配", [DL.processInput(s, 'do not').matched.length, DL.processInput(s, "don’t").matched.map(x => x.index)], [0, [1]]);
s = DL.createSession('It works.');
eq('worked 不匹配 works', DL.processInput(s, 'worked').matched.length, 0);
s = DL.createSession('He worked.');
eq('work 不匹配 worked', DL.processInput(s, 'work').matched.length, 0);
s = DL.createSession('I bought it.');
eq('buy 不匹配 bought', DL.processInput(s, 'buy').matched.length, 0);
eq('bought 匹配', DL.processInput(s, 'bought').matched.map(x => x.index), [1]);

console.log('== 重复单词逐个填写 ==');
s = DL.createSession('I think that you know that.');
r = DL.processInput(s, 'that');
eq('第一次 that 填最左边的 that（第 3 位）', [r.matched.map(x => x.index), filledWords(s)],
  [[2], ['____', '____', 'that:self', '____', '____', '____']]);
r = DL.processInput(s, 'that');
eq('第二次 that 填下一个（第 6 位）', r.matched.map(x => x.index), [5]);
r = DL.processInput(s, 'that');
eq('第三次 that 无空可填', [r.matched.length, r.unmatched], [0, ['that']]);
s = DL.createSession('that that that');
r = DL.processInput(s, 'that that');
eq('一次输入两个 that 填两个位置', r.matched.map(x => x.index), [0, 1]);
eq('再输入 that 填第三位', DL.processInput(s, 'that').matched.map(x => x.index), [2]);
s = DL.createSession('the cat and the dog');
r = DL.processInput(s, 'the');
eq('the 第一次只填一个（即使出现两次）', r.matched.map(x => x.index), [0]);
eq('the 第二次填另一个', DL.processInput(s, 'the').matched.map(x => x.index), [3]);

console.log('== 提示 / 答案 / 来源统计 ==');
s = DL.createSession('I want to buy some apples.');
DL.processInput(s, 'I want to');
eq('hintOne 填最左边未填（buy: 第 4 位）', [DL.hintOne(s), filledWords(s)],
  [3, ['I:self', 'want:self', 'to:self', 'buy:hint', '____', '____']]);
eq('hintOne 再填 some', DL.hintOne(s), 4);
eq('revealAll 只填最后 1 个，不覆盖前面', [DL.revealAll(s), filledWords(s), DL.stats(s)],
  [1, ['I:self', 'want:self', 'to:self', 'buy:hint', 'some:hint', 'apples:answer'],
   { total: 6, self: 3, hint: 2, answer: 1, unfilled: 0, filled: 6 }]);
eq('全填后 hintOne = -1, revealAll = 0', [DL.hintOne(s), DL.revealAll(s)], [-1, 0]);
s = DL.createSession('one two');
eq('revealAll 全部未填时', [DL.revealAll(s), DL.stats(s)], [2, { total: 2, self: 0, hint: 0, answer: 2, unfilled: 0, filled: 2 }]);

console.log('== 整句语音对齐 / 累计补全 ==');
// 反复说同一句完整句子，每次识别出不同的正确词
let sp = DL.createSession('How do you feel about taking the subway?');
let r1 = DL.processSpeech(sp, 'Now to me feel about making a sandwich.');
eq('第1次整句：只填 feel about 两个位置', [r1.newFilled.map(x => x.index), DL.stats(sp).self], [[3, 4], 2]);
let r2 = DL.processSpeech(sp, 'How do you think of making a sandwich.');
eq('第2次整句：保留旧词，新增 How do you', [r2.newFilled.map(x => x.index), DL.stats(sp).self], [[0, 1, 2], 5]);
let r3 = DL.processSpeech(sp, 'How are we thinking of taking the subway.');
eq('第3次整句：How 已填不重复计，新增 taking the subway', [r3.newFilled.map(x => x.index), r3.already, DL.stats(sp).self], [[5, 6, 7], 1, 8]);
// 重复单词：反复说前半句不能把 that 填到第二个 that
let sp2 = DL.createSession('I think that you know that.');
let a1 = DL.processSpeech(sp2, 'I think that.');
eq('重复词 第1次 "I think that" 只填第一个 that', [a1.newFilled.map(x => x.index), DL.stats(sp2).self], [[0, 1, 2], 3]);
let a2 = DL.processSpeech(sp2, 'I think that.');
eq('重复词 再重复同一句：不把 that 挪到第 6 格', [a2.newFilled.length, a2.already, DL.stats(sp2).self], [0, 3, 3]);
let a3 = DL.processSpeech(sp2, 'I think that you know that.');
eq('重复词 说完整句：新增 you know 和第二个 that', [a3.newFilled.map(x => x.index), DL.stats(sp2).self], [[3, 4, 5], 6]);
// 单独说一个词，优先填选中的格子（重复词）
let sp3 = DL.createSession('I think that you know that.');
DL.processSpeech(sp3, 'I think that.');
let ss1 = DL.processSpeech(sp3, 'that', 5);
eq('单独说 that + 选中第 6 格 → 填第 6 格', [ss1.newFilled.map(x => x.index), DL.stats(sp3).self], [[5], 4]);
let sp4 = DL.createSession('I think that you know that.');
let ss2 = DL.processSpeech(sp4, 'that');
eq('未选中时单独说 that → 填最左的 that（第 3 格）', ss2.newFilled.map(x => x.index), [2]);
// 分段说
let sp5 = DL.createSession('How do you feel about taking the subway?');
eq('分段说 feel about', DL.processSpeech(sp5, 'feel about').newFilled.map(x => x.index), [3, 4]);
eq('再分段说 How do you', DL.processSpeech(sp5, 'How do you').newFilled.map(x => x.index), [0, 1, 2]);
eq('再说 taking the subway', DL.processSpeech(sp5, 'taking the subway').newFilled.map(x => x.index), [5, 6, 7]);

console.log('\nPASS ' + pass + '  FAIL ' + fail);
process.exit(fail ? 1 : 0);
