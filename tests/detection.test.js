'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const detection = require('../js/core/detection');

const SAMPLE = Object.freeze([
  Object.freeze({ class: 'person', score: 0.92, bbox: [10, 20, 30, 40] }),
  Object.freeze({ class: 'cup', score: 0.4, bbox: [0, 0, 5, 5] }),
  Object.freeze({ class: 'person', score: 0.6, bbox: [50, 20, 30, 40] }),
  Object.freeze({ class: 'dog', score: 0.6, bbox: [1, 1, 2, 2] }),
]);

test('filterDetections 只保留分數大於等於門檻的結果', () => {
  const result = detection.filterDetections(SAMPLE, 0.6);
  assert.deepEqual(result.map((d) => d.class), ['person', 'person', 'dog']);
});

test('filterDetections 不會修改原陣列', () => {
  const input = [...SAMPLE];
  detection.filterDetections(input, 0.9);
  assert.equal(input.length, 4);
});

test('filterDetections 遇到不合法的門檻會丟出錯誤', () => {
  assert.throws(() => detection.filterDetections(SAMPLE, 1.5), RangeError);
  assert.throws(() => detection.filterDetections(SAMPLE, -0.1), RangeError);
  assert.throws(() => detection.filterDetections(SAMPLE, Number.NaN), RangeError);
});

test('filterDetections 遇到非陣列輸入回傳空陣列', () => {
  assert.deepEqual(detection.filterDetections(null, 0.5), []);
});

test('countByClass 依數量由多到少排序，數量相同時依英文名稱排序', () => {
  const counts = detection.countByClass(SAMPLE);
  assert.deepEqual(counts, [
    { label: 'person', name: '人', count: 2 },
    { label: 'cup', name: '杯子', count: 1 },
    { label: 'dog', name: '狗', count: 1 },
  ]);
});

test('summarizeCounts 產生中文摘要', () => {
  const counts = detection.countByClass(SAMPLE);
  assert.equal(detection.summarizeCounts(counts), '人×2、杯子×1、狗×1');
});

test('summarizeCounts 沒有物件時回傳提示文字', () => {
  assert.equal(detection.summarizeCounts([]), '未偵測到物件');
});

test('mirrorBox 將方框左右翻轉', () => {
  assert.deepEqual(detection.mirrorBox([10, 20, 30, 40], 100), [60, 20, 30, 40]);
});

test('mirrorBox 不會修改原陣列', () => {
  const box = [10, 20, 30, 40];
  detection.mirrorBox(box, 100);
  assert.deepEqual(box, [10, 20, 30, 40]);
});

test('colorForLabel 對同一個類別永遠回傳同一個顏色', () => {
  const first = detection.colorForLabel('person');
  assert.equal(detection.colorForLabel('person'), first);
  assert.match(first, /^hsl\(\d{1,3}, \d{1,3}%, \d{1,3}%\)$/);
});

test('colorForLabel 對不同類別通常回傳不同顏色', () => {
  const colors = new Set(['person', 'cup', 'dog', 'cat', 'car'].map(detection.colorForLabel));
  assert.ok(colors.size >= 4);
});

test('formatPercent 將分數轉成整數百分比', () => {
  assert.equal(detection.formatPercent(0.876), '88%');
  assert.equal(detection.formatPercent(0), '0%');
  assert.equal(detection.formatPercent(1), '100%');
});

test('formatPercent 會把超出範圍的值限制在 0%～100%', () => {
  assert.equal(detection.formatPercent(1.7), '100%');
  assert.equal(detection.formatPercent(-3), '0%');
  assert.equal(detection.formatPercent(Number.NaN), '0%');
});

test('boxIou：完全重疊是 1、不重疊是 0、一半重疊照面積計算', () => {
  assert.equal(detection.boxIou([0, 0, 10, 10], [0, 0, 10, 10]), 1);
  assert.equal(detection.boxIou([0, 0, 10, 10], [20, 20, 5, 5]), 0);
  assert.equal(detection.boxIou([0, 0, 10, 10], [5, 0, 10, 10]), 50 / 150);
  assert.equal(detection.boxIou([0, 0, 0, 0], [0, 0, 0, 0]), 0);
});

test('glideDetections：同類別而且重疊的框從舊位置滑到新位置，前段動得快', () => {
  const from = [{ class: 'cup', score: 0.8, bbox: [0, 0, 100, 100] }];
  const to = [{ class: 'cup', score: 0.9, bbox: [20, 0, 100, 100] }];
  assert.deepEqual(detection.glideDetections(from, to, 0)[0].bbox, [0, 0, 100, 100]);
  assert.deepEqual(detection.glideDetections(from, to, 1)[0].bbox, [20, 0, 100, 100]);
  const half = detection.glideDetections(from, to, 0.5)[0];
  assert.ok(half.bbox[0] > 10 && half.bbox[0] < 20, `一半時間應該已經走了一半以上：${half.bbox[0]}`);
  assert.equal(half.score, 0.9, '分數用新的');
  assert.equal(half.class, 'cup');
});

test('glideDetections：新出現的框直接出現、類別不同或離太遠不算同一個物體、消失的框直接拿掉', () => {
  const from = [
    { class: 'cup', score: 0.8, bbox: [0, 0, 10, 10] },
    { class: 'person', score: 0.9, bbox: [100, 100, 50, 50] },
  ];
  const to = [
    { class: 'dog', score: 0.7, bbox: [0, 0, 10, 10] },
    { class: 'cup', score: 0.8, bbox: [300, 300, 10, 10] },
  ];
  const result = detection.glideDetections(from, to, 0.5);
  assert.deepEqual(result.map((d) => d.bbox), [[0, 0, 10, 10], [300, 300, 10, 10]]);
  assert.equal(result.length, 2);
});

test('glideDetections：每個舊框只配給一個新框，結果不能被修改，超出 0～1 的 t 會夾住', () => {
  const from = [{ class: 'cup', score: 0.8, bbox: [0, 0, 100, 100] }];
  const to = [
    { class: 'cup', score: 0.9, bbox: [10, 0, 100, 100] },
    { class: 'cup', score: 0.6, bbox: [5, 0, 100, 100] },
  ];
  const result = detection.glideDetections(from, to, 0);
  const moved = result.filter((d) => d.bbox[0] === 0);
  assert.equal(moved.length, 1, '只有一個新框從舊位置開始');
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(detection.glideDetections(from, [to[0]], -1)[0].bbox, [0, 0, 100, 100]);
  assert.deepEqual(detection.glideDetections(from, [to[0]], 5)[0].bbox, [10, 0, 100, 100]);
  assert.deepEqual(detection.glideDetections([], to, 0.5).map((d) => d.bbox), to.map((d) => d.bbox));
});
