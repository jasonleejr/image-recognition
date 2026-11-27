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
