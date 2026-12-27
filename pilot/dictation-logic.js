/* 听写训练的纯逻辑（不碰 DOM/音频），供 pilot.js 和自动化测试共用。
 * - 目标句分词：I'm / don't / you'll 算 1 个词；标点不占空
 * - 任意顺序输入：每个输入词只匹配一个尚未填写的位置；重复词从左到右填
 * - 严格匹配：只忽略大小写、首尾标点、直/弯撇号、多余空格
 * - 来源区分：self 自己填对 / hint 提示 / answer 显示答案
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DictationLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WORD_RE = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;

  function tokenize(text) {
    return String(text == null ? '' : text).match(WORD_RE) || [];
  }

  function normalizeWord(w) {
    let s = String(w == null ? '' : w).replace(/[’‘]/g, "'").toLowerCase();
    s = s.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    return s;
  }

  // 逐字母打字用的形式：忽略撇号和连字符（you'll → youll），只保留小写字母数字
  function typingForm(word) {
    return normalizeWord(word).replace(/[^a-z0-9]/g, '');
  }

  // 把输入字符串切成候选词（按空白切分；每段再做 normalizeWord）
  function splitInput(text) {
    return String(text == null ? '' : text).split(/\s+/).map(function (x) { return x.trim(); }).filter(Boolean);
  }

  // 语块分行：按 chunks 逐块分词，返回 [[start, endExclusive], ...]；若不吻合则整句一行
  function chunkRanges(chunks, words) {
    const n = words.length;
    if (!Array.isArray(chunks) || !chunks.length) return n ? [[0, n]] : [];
    const ranges = [];
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      const toks = tokenize(chunks[i]);
      if (!toks.length) continue;
      const a = pos, b = pos + toks.length;
      if (b > n) return [[0, n]];
      ranges.push([a, b]);
      pos = b;
    }
    if (pos !== n) return [[0, n]];
    return ranges;
  }

  function createSession(text, chunks) {
    const words = tokenize(text);
    const norms = words.map(normalizeWord);
    const keys = norms.map(function (x) { return x.replace(/[^a-z0-9]/g, ''); }); // 打字/听写匹配键：you'll 与 youll 等价
    const lines = chunkRanges(chunks, words);
    return {
      words: words, norms: norms, keys: keys, lines: lines,
      filled: words.map(function () { return null; })  // null | {source:'self'|'hint'|'answer'}
    };
  }

  function stats(s) {
    let self = 0, hint = 0, answer = 0, unfilled = 0;
    for (let i = 0; i < s.filled.length; i++) {
      const f = s.filled[i];
      if (!f) unfilled++;
      else if (f.source === 'self') self++;
      else if (f.source === 'hint') hint++;
      else answer++;
    }
    return { total: s.filled.length, self: self, hint: hint, answer: answer, unfilled: unfilled, filled: s.filled.length - unfilled };
  }

  function isComplete(s) { return stats(s).unfilled === 0; }

  // 处理一段输入（一个词、几个词或整句）。每个输入词只填一个最靠左的未填位置。
  function processInput(s, inputText) {
    const tokens = splitInput(inputText);
    const matched = [], unmatched = [];
    for (let k = 0; k < tokens.length; k++) {
      const key = typingForm(tokens[k]);
      if (!key) continue;
      let hit = -1;
      for (let i = 0; i < s.keys.length; i++) {
        if (!s.filled[i] && s.keys[i] === key) { hit = i; break; }
      }
      if (hit >= 0) {
        s.filled[hit] = { source: 'self' };
        matched.push({ token: tokens[k], index: hit, word: s.words[hit] });
      } else {
        unmatched.push(tokens[k]);
      }
    }
    return { matched: matched, unmatched: unmatched, complete: isComplete(s) };
  }

  // 整句语音识别结果按原文顺序对齐（保留已填位置，不因重复说同一片段把同词挪到另一个位置）
  // 返回 { newFilled:[{index,word}], matchedCount, already, unmatched:[token] }
  function processSpeech(s, inputText, selectedIdx) {
    const tokens = splitInput(inputText).map(function (t) { return { raw: t, key: typingForm(t) }; })
      .filter(function (x) { return x.key; });
    const newFilled = [], unmatched = [];
    if (!tokens.length) return { newFilled: newFilled, matchedCount: 0, already: 0, unmatched: unmatched };
    const selOk = typeof selectedIdx === 'number' && selectedIdx >= 0 && selectedIdx < s.keys.length && !s.filled[selectedIdx];
    // 单独说一个词、且正好是当前选中格的词：优先填选中格（重复词场景）
    if (tokens.length === 1 && selOk && s.keys[selectedIdx] === tokens[0].key) {
      s.filled[selectedIdx] = { source: 'self' };
      newFilled.push({ index: selectedIdx, word: s.words[selectedIdx] });
      return { newFilled: newFilled, matchedCount: 1, already: 0, unmatched: unmatched };
    }
    let pointer = 0, matched = 0, already = 0;
    for (let k = 0; k < tokens.length; k++) {
      let hit = -1;
      for (let i = pointer; i < s.keys.length; i++) {
        if (s.keys[i] === tokens[k].key) { hit = i; break; }
      }
      if (hit < 0) { unmatched.push(tokens[k].raw); continue; }
      pointer = hit + 1;
      matched++;
      if (!s.filled[hit]) {
        s.filled[hit] = { source: 'self' };
        newFilled.push({ index: hit, word: s.words[hit] });
      } else {
        already++;
      }
    }
    return { newFilled: newFilled, matchedCount: matched, already: already, unmatched: unmatched };
  }

  // 提示一个词：最左边尚未填写的位置，返回索引；没有空则返回 -1
  function hintOne(s) {
    for (let i = 0; i < s.filled.length; i++) {
      if (!s.filled[i]) { s.filled[i] = { source: 'hint' }; return i; }
    }
    return -1;
  }

  // 显示答案：把所有尚未填写的词标成 answer；返回填入数量
  function revealAll(s) {
    let c = 0;
    for (let i = 0; i < s.filled.length; i++) {
      if (!s.filled[i]) { s.filled[i] = { source: 'answer' }; c++; }
    }
    return c;
  }

  return {
    tokenize: tokenize,
    normalizeWord: normalizeWord,
    typingForm: typingForm,
    splitInput: splitInput,
    chunkRanges: chunkRanges,
    createSession: createSession,
    stats: stats,
    isComplete: isComplete,
    processInput: processInput,
    processSpeech: processSpeech,
    hintOne: hintOne,
    revealAll: revealAll
  };
});
