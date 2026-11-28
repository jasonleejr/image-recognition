'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pixels = require('../js/core/pixels');

test('rgbaToPlanar：RGBA 交錯轉成 R、G、B 三個平面，丟掉 alpha，數值不縮放', () => {
  // 2×1 的影像：第一個像素 (10, 20, 30)，第二個像素 (40, 50, 60)
  const rgba = Uint8ClampedArray.from([10, 20, 30, 255, 40, 50, 60, 0]);
  const planar = pixels.rgbaToPlanar(rgba, 2, 1);
  assert.deepEqual(Array.from(planar), [10, 40, 20, 50, 30, 60]);
  assert.ok(planar instanceof Float32Array);
});

test('rgbaToPlanar：尺寸或長度不對時丟出錯誤', () => {
  assert.throws(() => pixels.rgbaToPlanar(new Uint8ClampedArray(8), 3, 1), /長度/);
  assert.throws(() => pixels.rgbaToPlanar(new Uint8ClampedArray(8), 0, 2), /正整數/);
  assert.throws(() => pixels.rgbaToPlanar(null, 1, 1), /長度/);
});

test('softmaxTopK：機率總和為 1，依高到低排序並只取前 k 個', () => {
  const top = pixels.softmaxTopK([1, 3, 2], 2);
  assert.deepEqual(top.map((t) => t.index), [1, 2]);
  const all = pixels.softmaxTopK([1, 3, 2], 5);
  assert.equal(all.length, 3);
  assert.ok(Math.abs(all.reduce((s, t) => s + t.probability, 0) - 1) < 1e-9);
});

test('softmaxTopK：很大的 logits 不會溢位成 NaN', () => {
  const [first] = pixels.softmaxTopK([1000, 999, -1000], 1);
  assert.equal(first.index, 0);
  assert.ok(Number.isFinite(first.probability));
  assert.ok(first.probability > 0.7);
});

test('softmaxTopK：空輸出或錯誤的 k 丟出錯誤', () => {
  assert.throws(() => pixels.softmaxTopK([], 1), /沒有輸出/);
  assert.throws(() => pixels.softmaxTopK([1, 2], 0), /正整數/);
});

test('isOutOfMemory：辨認 ONNX Runtime 與瀏覽器的記憶體不足訊息', () => {
  // 這一句是在 onnxruntime-web 的 WASM 後端實際測到的錯誤訊息
  assert.equal(pixels.isOutOfMemory(new Error("Can't create a session. failed to allocate a buffer of size 1884387833.")), true);
  assert.equal(pixels.isOutOfMemory(new RangeError('Array buffer allocation failed')), true);
  assert.equal(pixels.isOutOfMemory(new Error('模型下載失敗')), false);
  assert.equal(pixels.isOutOfMemory(undefined), false);
});

test('isWorkerStartFailure：辨認背景 Worker 沒有啟動的錯誤', () => {
  // 這一句是在 headless Edge 158（file://）開啟 proxy 時實際測到的
  assert.equal(pixels.isWorkerStartFailure(new Error('no available backend found. ERR: [wasm] [object Event]')), true);
  assert.equal(pixels.isWorkerStartFailure(new Error("previous call to 'initWasm()' failed.")), true);
  assert.equal(pixels.isWorkerStartFailure(new Error('failed to allocate a buffer of size 1884387833')), false);
  assert.equal(pixels.isWorkerStartFailure(null), false);
});

test('rgbaToPlanar：可以指定倍率，D-FINE 用 1/255 把 0–255 換成 0–1', () => {
  const rgba = Uint8ClampedArray.from([255, 0, 51, 255]);
  const planar = pixels.rgbaToPlanar(rgba, 1, 1, pixels.UNIT_SCALE);
  assert.ok(Math.abs(planar[0] - 1) < 1e-6);
  assert.equal(planar[1], 0);
  assert.ok(Math.abs(planar[2] - 0.2) < 1e-6);
  assert.throws(() => pixels.rgbaToPlanar(rgba, 1, 1, 0), /倍率/);
});
