'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const metrics = require('../js/core/metrics');

test('createFpsMeter 初始 FPS 為 0', () => {
  const meter = metrics.createFpsMeter();
  assert.equal(meter.fps, 0);
  assert.equal(meter.lastTime, null);
});

test('tickFps 第一次只記錄時間', () => {
  const meter = metrics.tickFps(metrics.createFpsMeter(), 1000);
  assert.equal(meter.fps, 0);
  assert.equal(meter.lastTime, 1000);
});

test('tickFps 第二次直接採用瞬間 FPS', () => {
  let meter = metrics.tickFps(metrics.createFpsMeter(), 1000);
  meter = metrics.tickFps(meter, 1100);
  assert.ok(Math.abs(meter.fps - 10) < 1e-9);
});

test('tickFps 之後以平滑方式更新', () => {
  let meter = { fps: 10, lastTime: 0 };
  meter = metrics.tickFps(meter, 50, 0.5);
  assert.ok(Math.abs(meter.fps - 15) < 1e-9);
});

test('tickFps 不修改原物件，時間沒前進時維持原 FPS', () => {
  const original = { fps: 12, lastTime: 500 };
  const next = metrics.tickFps(original, 500);
  assert.equal(next.fps, 12);
  assert.equal(original.lastTime, 500);
  assert.notEqual(next, original);
});

test('tickFps 拒絕不合法的平滑係數', () => {
  assert.throws(() => metrics.tickFps(metrics.createFpsMeter(), 1, 1), RangeError);
  assert.throws(() => metrics.tickFps(metrics.createFpsMeter(), 1, -0.1), RangeError);
});
