'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const geometry = require('../js/core/geometry');

test('fitWithin 將過大的橫向畫面縮到最長邊上限', () => {
  assert.deepEqual(geometry.fitWithin(1920, 1080, 1280), { width: 1280, height: 720, scale: 1280 / 1920 });
});

test('fitWithin 將過大的直向畫面縮到最長邊上限', () => {
  assert.deepEqual(geometry.fitWithin(1000, 2000, 1000), { width: 500, height: 1000, scale: 0.5 });
});

test('fitWithin 不會放大較小的畫面', () => {
  assert.deepEqual(geometry.fitWithin(640, 480, 1280), { width: 640, height: 480, scale: 1 });
});

test('fitWithin 輸出整數的寬高', () => {
  const result = geometry.fitWithin(1001, 333, 500);
  assert.ok(Number.isInteger(result.width));
  assert.ok(Number.isInteger(result.height));
});

test('fitWithin 拒絕不合法的尺寸', () => {
  assert.throws(() => geometry.fitWithin(0, 100, 100), RangeError);
  assert.throws(() => geometry.fitWithin(100, -1, 100), RangeError);
  assert.throws(() => geometry.fitWithin(100, 100, Number.NaN), RangeError);
});

test('scaleBox 依比例縮放方框，且不修改原陣列', () => {
  const box = [10, 20, 30, 40];
  assert.deepEqual(geometry.scaleBox(box, 0.5), [5, 10, 15, 20]);
  assert.deepEqual(box, [10, 20, 30, 40]);
});
