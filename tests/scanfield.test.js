'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const scanfield = require('../js/core/scanfield');

const TONES = new Set(['ink', 'violet', 'amber', 'teal']);

test('createRandom 同一個種子產生同一串亂數', () => {
  const a = scanfield.createRandom(42);
  const b = scanfield.createRandom(42);
  const first = [a(), a(), a(), a()];
  const second = [b(), b(), b(), b()];
  assert.deepEqual(first, second);
});

test('createRandom 不同種子產生不同的亂數', () => {
  const a = scanfield.createRandom(1);
  const b = scanfield.createRandom(2);
  assert.notEqual(a(), b());
});

test('createRandom 的值都落在 0 到 1 之間（不含 1）', () => {
  const random = scanfield.createRandom(7);
  for (let i = 0; i < 2000; i += 1) {
    const value = random();
    assert.ok(value >= 0 && value < 1, `第 ${i} 個值超出範圍：${value}`);
  }
});

test('createRandom 拒絕不是有限數字的種子', () => {
  assert.throws(() => scanfield.createRandom(Number.NaN), TypeError);
  assert.throws(() => scanfield.createRandom('42'), TypeError);
});

test('buildField 產生指定數量、全部在畫面內的點', () => {
  const points = scanfield.buildField({ width: 640, height: 480, count: 300, random: scanfield.createRandom(3) });
  assert.equal(points.length, 300);
  for (const p of points) {
    assert.ok(p.x >= 0 && p.x <= 640, `x 超出畫面：${p.x}`);
    assert.ok(p.y >= 0 && p.y <= 480, `y 超出畫面：${p.y}`);
    assert.ok(p.size > 0);
    assert.ok(p.phase >= 0 && p.phase < Math.PI * 2);
    assert.ok(TONES.has(p.tone), `未知的顏色：${p.tone}`);
  }
});

test('buildField 大部分的點集中在中央，外圍只有少量散點', () => {
  const width = 1000;
  const height = 1000;
  const points = scanfield.buildField({ width, height, count: 600, random: scanfield.createRandom(11) });
  const central = points.filter((p) => Math.hypot(p.x - width / 2, p.y - height / 2) < width * 0.45);
  assert.ok(central.length / points.length > 0.7, `中央只有 ${central.length} 個點`);
});

test('buildField 大部分是白點，彩色點只用來點綴', () => {
  const points = scanfield.buildField({ width: 800, height: 600, count: 500, random: scanfield.createRandom(5) });
  const ink = points.filter((p) => p.tone === 'ink').length;
  assert.ok(ink / points.length > 0.55, `白點只有 ${ink} 個`);
  assert.ok(points.some((p) => p.tone !== 'ink'), '應該要有彩色點');
});

test('buildField 同一個種子產生相同的點，且結果不能被修改', () => {
  const make = () => scanfield.buildField({ width: 320, height: 240, count: 50, random: scanfield.createRandom(9) });
  const points = make();
  assert.deepEqual(points, make());
  assert.ok(Object.isFrozen(points));
  assert.ok(Object.isFrozen(points[0]));
});

test('buildField 拒絕不合法的尺寸與數量', () => {
  const random = scanfield.createRandom(1);
  assert.throws(() => scanfield.buildField({ width: 0, height: 100, count: 10, random }), RangeError);
  assert.throws(() => scanfield.buildField({ width: 100, height: -5, count: 10, random }), RangeError);
  assert.throws(() => scanfield.buildField({ width: 100, height: 100, count: 0, random }), RangeError);
  assert.throws(() => scanfield.buildField({ width: 100, height: 100, count: 1.5, random }), RangeError);
  assert.throws(() => scanfield.buildField({ width: 100, height: 100, count: scanfield.MAX_POINTS + 1, random }), RangeError);
  assert.throws(() => scanfield.buildField({ width: 100, height: 100, count: 10, random: null }), TypeError);
});

test('scanGlow 在掃描線上最亮、超出光帶就是 0', () => {
  assert.equal(scanfield.scanGlow(200, 200, 40), 1);
  assert.equal(scanfield.scanGlow(260, 200, 40), 0);
  assert.equal(scanfield.scanGlow(140, 200, 40), 0);
  assert.equal(scanfield.scanGlow(220, 200, 40), 0.5);
  assert.equal(scanfield.scanGlow(180, 200, 40), 0.5);
});

test('scanGlow 的光帶寬度必須是正數', () => {
  assert.throws(() => scanfield.scanGlow(0, 0, 0), RangeError);
  assert.throws(() => scanfield.scanGlow(0, 0, Number.NaN), RangeError);
});

test('lockBox 的框完整落在畫面內並留邊', () => {
  const random = scanfield.createRandom(21);
  for (let i = 0; i < 200; i += 1) {
    const box = scanfield.lockBox({ width: 600, height: 400, random, labels: ['人', '貓'] });
    assert.ok(box.x >= 0 && box.y >= 0, `框超出左上：${JSON.stringify(box)}`);
    assert.ok(box.x + box.w <= 600 && box.y + box.h <= 400, `框超出右下：${JSON.stringify(box)}`);
    assert.ok(box.w > 0 && box.h > 0);
  }
});

test('lockBox 的標籤取自清單，信心分數在 0.80 到 0.99 之間且只到小數第二位', () => {
  const labels = ['人', '貓', '杯子'];
  const random = scanfield.createRandom(8);
  for (let i = 0; i < 100; i += 1) {
    const box = scanfield.lockBox({ width: 500, height: 500, random, labels });
    assert.ok(labels.includes(box.label));
    assert.ok(box.score >= 0.8 && box.score <= 0.99, `分數超出範圍：${box.score}`);
    assert.equal(Math.round(box.score * 100) / 100, box.score);
  }
});

test('lockBox 拒絕空的標籤清單與不合法的尺寸', () => {
  const random = scanfield.createRandom(1);
  assert.throws(() => scanfield.lockBox({ width: 100, height: 100, random, labels: [] }), RangeError);
  assert.throws(() => scanfield.lockBox({ width: 0, height: 100, random, labels: ['人'] }), RangeError);
});

test('easeOutCubic 從 0 到 1、超出範圍會夾住、前段變化快', () => {
  assert.equal(scanfield.easeOutCubic(0), 0);
  assert.equal(scanfield.easeOutCubic(1), 1);
  assert.equal(scanfield.easeOutCubic(-3), 0);
  assert.equal(scanfield.easeOutCubic(9), 1);
  assert.ok(scanfield.easeOutCubic(0.5) > 0.5);
});

test('linkNeighbors 只連距離夠近的點，每對只出現一次', () => {
  const points = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 0, y: 10 },
    { x: 500, y: 500 },
  ];
  const links = scanfield.linkNeighbors(points, 12, 3);
  assert.deepEqual(links.map((pair) => [...pair]), [[0, 1], [0, 2]]);
});

test('linkNeighbors 每個點最多連 maxLinks 條線', () => {
  const points = scanfield.buildField({ width: 300, height: 300, count: 200, random: scanfield.createRandom(4) });
  const links = scanfield.linkNeighbors(points, 80, 3);
  const degree = new Array(points.length).fill(0);
  for (const [a, b] of links) {
    assert.ok(a < b);
    assert.ok(Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y) <= 80);
    degree[a] += 1;
    degree[b] += 1;
  }
  assert.ok(degree.every((d) => d <= 3), `有點超過 3 條線：${Math.max(...degree)}`);
  assert.ok(links.length > 0);
  assert.ok(Object.isFrozen(links));
});

test('linkNeighbors 拒絕不合法的距離與上限', () => {
  assert.deepEqual([...scanfield.linkNeighbors([], 10, 2)], []);
  assert.throws(() => scanfield.linkNeighbors([{ x: 0, y: 0 }], 0, 2), RangeError);
  assert.throws(() => scanfield.linkNeighbors([{ x: 0, y: 0 }], 10, 0), RangeError);
  assert.throws(() => scanfield.linkNeighbors([{ x: 0, y: 0 }], 10, 1.5), RangeError);
});

test('pointCountFor 依面積決定點數，並有上下限', () => {
  assert.equal(scanfield.pointCountFor(100, 100, false), scanfield.MIN_POINTS);
  assert.equal(scanfield.pointCountFor(5000, 5000, false), scanfield.MAX_FIELD_POINTS);
  const mid = scanfield.pointCountFor(600, 600, false);
  assert.ok(mid > scanfield.MIN_POINTS && mid < scanfield.MAX_FIELD_POINTS);
  assert.ok(Number.isInteger(mid));
});

test('pointCountFor 在手機與低記憶體裝置上用比較少的點', () => {
  assert.ok(scanfield.pointCountFor(600, 600, true) < scanfield.pointCountFor(600, 600, false));
  assert.ok(scanfield.pointCountFor(100, 100, true) >= 1);
});

test('pointCountFor 減半後也不少於下限，手機上的網格才不會太稀', () => {
  assert.equal(scanfield.pointCountFor(340, 255, true), scanfield.MIN_POINTS);
});
