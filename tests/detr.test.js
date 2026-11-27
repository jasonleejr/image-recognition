'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const detr = require('../js/core/detr');

const logit = (p) => Math.log(p / (1 - p));

test('decode 用 sigmoid 計分，並換算成原圖像素的 [x, y, w, h]', () => {
  // Arrange：2 個候選框 × 3 類；第 0 框第 2 類 0.9，第 1 框第 0 類 0.6
  const logits = [logit(0.1), logit(0.2), logit(0.9), logit(0.6), logit(0.05), logit(0.05)];
  const boxes = [0.5, 0.5, 0.5, 0.5, 0.25, 0.25, 0.1, 0.1];
  // Act
  const result = detr.decode({ logits, boxes, numQueries: 2, numClasses: 3, width: 200, height: 100, maxResults: 10, minScore: 0.5 });
  // Assert
  assert.equal(result.length, 2);
  assert.equal(result[0].classIndex, 2);
  assert.ok(Math.abs(result[0].score - 0.9) < 1e-9);
  assert.deepEqual(result[0].bbox.map((v) => Math.round(v)), [50, 25, 100, 50]);
  assert.equal(result[1].classIndex, 0);
  assert.deepEqual(result[1].bbox.map((v) => Math.round(v)), [40, 20, 20, 10]);
});

test('decode 可以偵測最後一個類別（D-FINE 沒有背景類別，牙刷不能被丟掉）', () => {
  const logits = [logit(0.01), logit(0.01), logit(0.95)];
  const boxes = [0.5, 0.5, 0.2, 0.2];
  const result = detr.decode({ logits, boxes, numQueries: 1, numClasses: 3, width: 10, height: 10, maxResults: 5, minScore: 0.5 });
  assert.equal(result.length, 1);
  assert.equal(result[0].classIndex, 2);
});

test('decode 依分數排序並限制數量', () => {
  const logits = [logit(0.7), logit(0.8), logit(0.9), logit(0.6)];
  const boxes = [0.5, 0.5, 0.2, 0.2, 0.5, 0.5, 0.2, 0.2];
  const result = detr.decode({ logits, boxes, numQueries: 2, numClasses: 2, width: 10, height: 10, maxResults: 2, minScore: 0.1 });
  assert.deepEqual(result.map((r) => Math.round(r.score * 10)), [9, 8]);
});

test('decode 把超出畫面的框裁在圖片範圍內，並丟掉面積為 0 的框', () => {
  const logits = [logit(0.9), logit(0.9)];
  const boxes = [0.0, 0.0, 0.5, 0.5, 1.5, 1.5, 0.2, 0.2];
  const result = detr.decode({ logits, boxes, numQueries: 2, numClasses: 1, width: 100, height: 100, maxResults: 10, minScore: 0.5 });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].bbox.map((v) => Math.round(v)), [0, 0, 25, 25]);
});

test('decode 拒絕形狀不符的輸入', () => {
  const base = { numQueries: 1, numClasses: 2, width: 10, height: 10, maxResults: 5, minScore: 0.5 };
  assert.throws(() => detr.decode({ ...base, logits: [0], boxes: [0, 0, 0, 0] }), /logits/);
  assert.throws(() => detr.decode({ ...base, logits: [0, 0], boxes: [0, 0] }), /boxes/);
  assert.throws(() => detr.decode({ ...base, logits: [0, 0], boxes: [0, 0, 0, 0], width: 0 }), /寬高/);
  assert.throws(() => detr.decode({ ...base, numClasses: 0, logits: [], boxes: [0, 0, 0, 0] }), /正整數/);
});

test('cornersToBbox 轉換角點座標，也能處理顛倒的角點', () => {
  assert.deepEqual(detr.cornersToBbox({ xmin: 10, ymin: 20, xmax: 50, ymax: 80 }), [10, 20, 40, 60]);
  assert.deepEqual(detr.cornersToBbox({ xmin: 50, ymin: 80, xmax: 10, ymax: 20 }), [10, 20, 40, 60]);
  assert.throws(() => detr.cornersToBbox({ xmin: 'a', ymin: 0, xmax: 1, ymax: 1 }), /有限數值/);
  assert.throws(() => detr.cornersToBbox(null), /有限數值/);
});

test('firstVector 從 [1, D] 或 [1, N, D] 取出第一個向量', () => {
  assert.deepEqual(Array.from(detr.firstVector({ data: [1, 2, 3], dims: [1, 3] })), [1, 2, 3]);
  assert.deepEqual(Array.from(detr.firstVector({ data: [1, 2, 3, 4, 5, 6], dims: [1, 2, 3] })), [1, 2, 3]);
  assert.throws(() => detr.firstVector({ data: [1], dims: [1] }), /形狀/);
  assert.throws(() => detr.firstVector({ data: [1], dims: [1, 3] }), /維度/);
});
