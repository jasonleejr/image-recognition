'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zeroshot = require('../js/core/zeroshot');

test('unit：回傳長度為 1 的新向量，不修改輸入', () => {
  const input = [3, 4];
  const out = zeroshot.unit(input);
  assert.deepEqual(Array.from(out), [0.6000000238418579, 0.800000011920929]);
  assert.deepEqual(input, [3, 4]);
  assert.throws(() => zeroshot.unit([0, 0]), RangeError);
});

test('rowsOf：把 [N, D] 平面資料切成 N 個單位向量；形狀不對時丟出錯誤', () => {
  const rows = zeroshot.rowsOf(new Float32Array([2, 0, 0, 5]), [2, 2]);
  assert.equal(rows.length, 2);
  assert.deepEqual(Array.from(rows[0]), [1, 0]);
  assert.deepEqual(Array.from(rows[1]), [0, 1]);
  assert.throws(() => zeroshot.rowsOf([1, 2, 3], [2, 2]), RangeError);
});

test('scores：等於 sigmoid(scale × cos + bias)，與合併版模型的 logits 定義相同', () => {
  // SigLIP 2 g/16 的常數：exp(logit_scale) = 108.333…，logit_bias = −15.98…
  const calibration = { scale: 108.33345794677734, bias: -15.980569839477539 };
  const rows = zeroshot.rowsOf([1, 0, 0, 1], [2, 2]);
  const [same, orthogonal] = zeroshot.scores([2, 0], rows, calibration);
  assert.ok(Math.abs(same - 1 / (1 + Math.exp(-(108.33345794677734 - 15.980569839477539)))) < 1e-12);
  assert.ok(Math.abs(orthogonal - 1 / (1 + Math.exp(15.980569839477539))) < 1e-12);
  assert.ok(same > orthogonal);
});

test('scores：維度不同或常數不合法時丟出錯誤', () => {
  const rows = zeroshot.rowsOf([1, 0, 0], [1, 3]);
  assert.throws(() => zeroshot.scores([1, 0], rows, { scale: 1, bias: 0 }), RangeError);
  assert.throws(() => zeroshot.scores([1, 0, 0], rows, { scale: Number.NaN, bias: 0 }), RangeError);
});
