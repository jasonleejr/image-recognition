'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const prompts = require('../js/core/prompts');

test('parseLabels 解析「中文=英文」與只有中文的行，忽略空行', () => {
  const { labels, errors } = prompts.parseLabels('貓=cat\n\n  珍珠奶茶  \n機車＝scooter');
  assert.deepEqual(errors, []);
  assert.deepEqual(
    labels.map((l) => [l.display, l.query, l.hasEnglish]),
    [
      ['貓', 'cat', true],
      ['珍珠奶茶', '珍珠奶茶', false],
      ['機車', 'scooter', true],
    ],
  );
});

test('parseLabels 回報重複、缺名稱與過長的行', () => {
  const long = 'a'.repeat(prompts.MAX_LABEL_LENGTH + 1);
  const { labels, errors } = prompts.parseLabels(`貓\n貓\n=cat\n${long}`);
  assert.equal(labels.length, 1);
  assert.equal(errors.length, 3);
});

test('parseLabels 超過上限時只取前面的類別並提示', () => {
  const text = Array.from({ length: prompts.MAX_LABELS + 3 }, (_, i) => `c${i}`).join('\n');
  const { labels, errors } = prompts.parseLabels(text);
  assert.equal(labels.length, prompts.MAX_LABELS);
  assert.match(errors[0], /最多/);
});

test('parseLabels 非字串輸入回傳錯誤而不是丟例外', () => {
  assert.deepEqual(prompts.parseLabels(undefined).labels, []);
});

test('hypothesis 依語言套用句型；missingEnglish 找出沒附英文的類別', () => {
  const { labels } = prompts.parseLabels('貓=cat\n奶茶');
  assert.equal(prompts.hypothesis(labels[0]), 'This is a photo of cat.');
  assert.equal(prompts.hypothesis(labels[1]), '這是一張奶茶的照片。');
  assert.deepEqual(prompts.missingEnglish(labels), ['奶茶']);
});

test('hypothesis 把英文類別轉成小寫（SigLIP 2 用小寫文字訓練）', () => {
  const { labels } = prompts.parseLabels('珍珠奶茶=Bubble Tea\niPhone');
  assert.equal(prompts.hypothesis(labels[0]), 'This is a photo of bubble tea.');
  assert.equal(prompts.hypothesis(labels[1]), 'This is a photo of iphone.');
});
