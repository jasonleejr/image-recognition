'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pacing = require('../js/core/pacing');

/** 連續回報同一個耗時 n 次。 */
function feed(state, ms, times) {
  let next = state;
  for (let i = 0; i < times; i += 1) {
    next = pacing.step(next, ms);
  }
  return next;
}

test('isTooSlow：已經縮到最小、平均仍超過目標 3 倍才建議換較輕的模型；資料不夠或還能再縮時不建議', () => {
  const smallest = pacing.createPacer(Math.min(...pacing.SIDES));
  assert.equal(pacing.isTooSlow(smallest), false);
  // 實測：i7-8650U 內顯，D-FINE-M 在 384 每次約 675 毫秒
  assert.equal(pacing.isTooSlow(feed(smallest, 675, 3)), true);
  assert.equal(pacing.isTooSlow(feed(smallest, 675, 2)), false);
  // D-FINE-S 約 290 毫秒：剛好超過 3 倍；自己訓練的模型約 130 毫秒：不提醒
  assert.equal(pacing.isTooSlow(feed(smallest, 290, 3)), true);
  assert.equal(pacing.isTooSlow(feed(smallest, 130, 5)), false);
  // 還能縮小的時候先縮小，不提醒
  const large = pacing.createPacer(pacing.FULL_SIDE);
  assert.equal(pacing.isTooSlow({ ...large, averageMs: 675, samples: 5 }), false);
  assert.equal(pacing.isTooSlow(null), false);
});

test('可用的輸入邊長都是 32 的倍數（D-FINE 的特徵圖最粗是 1/32），最大就是模型原本的 640', () => {
  assert.ok(pacing.SIDES.length >= 4);
  pacing.SIDES.forEach((side) => assert.equal(side % 32, 0, String(side)));
  assert.equal(Math.max(...pacing.SIDES), pacing.FULL_SIDE);
  assert.equal(pacing.FULL_SIDE, 640);
  assert.deepEqual([...pacing.SIDES], [...pacing.SIDES].sort((a, b) => a - b));
});

test('initialSide：手機從小的開始（CPU 最小），電腦用顯示卡時直接用原尺寸', () => {
  const phoneCpu = pacing.initialSide({ constrained: true, device: 'wasm' });
  const phoneGpu = pacing.initialSide({ constrained: true, device: 'webgpu' });
  const pcCpu = pacing.initialSide({ constrained: false, device: 'wasm' });
  const pcGpu = pacing.initialSide({ constrained: false, device: 'webgpu' });
  assert.equal(phoneCpu, Math.min(...pacing.SIDES));
  assert.ok(phoneGpu > phoneCpu && phoneGpu < pacing.FULL_SIDE);
  assert.ok(pcCpu < pacing.FULL_SIDE);
  assert.equal(pcGpu, pacing.FULL_SIDE);
  [phoneCpu, phoneGpu, pcCpu, pcGpu].forEach((side) => assert.ok(pacing.SIDES.includes(side)));
});

test('step：每次辨識太久就把輸入縮小一級，一直很慢會縮到最小為止', () => {
  const start = pacing.createPacer(640);
  const slower = feed(start, pacing.TARGET_MS * 1.6, 6);
  assert.ok(slower.side < 640);
  const slowest = feed(start, pacing.TARGET_MS * 1.6, 200);
  assert.equal(slowest.side, Math.min(...pacing.SIDES));
});

test('step：遠遠超過目標時一次縮兩級，更快回到順暢', () => {
  const start = pacing.createPacer(640);
  const index = pacing.SIDES.indexOf(640);
  const after = feed(start, pacing.TARGET_MS * 6, 5);
  assert.ok(after.side <= pacing.SIDES[index - 2]);
});

test('step：很快的裝置會慢慢放大回原尺寸；剛好在目標附近就不動', () => {
  const small = pacing.createPacer(320);
  assert.equal(feed(small, pacing.TARGET_MS * 0.2, 200).side, pacing.FULL_SIDE);
  const steady = pacing.createPacer(448);
  assert.equal(feed(steady, pacing.TARGET_MS, 100).side, 448);
  assert.equal(feed(steady, pacing.TARGET_MS * 0.8, 100).side, 448);
});

test('step：換尺寸後的第一次不算（顯示卡要重新編譯，一定特別慢），不會因此一路縮到底', () => {
  let changed = pacing.createPacer(640);
  while (changed.side === 640) {
    changed = pacing.step(changed, pacing.TARGET_MS * 1.6);
  }
  // 剛換完的第一次很慢（編譯），之後都很快：不應該再縮
  const afterSpike = pacing.step(changed, pacing.TARGET_MS * 20);
  assert.equal(afterSpike.side, changed.side);
  assert.equal(feed(afterSpike, pacing.TARGET_MS * 0.9, 20).side, changed.side);
});

test('step：不合理的耗時（負數、NaN）直接忽略；狀態不可被修改', () => {
  const start = pacing.createPacer(448);
  assert.equal(pacing.step(start, Number.NaN), start);
  assert.equal(pacing.step(start, -5), start);
  assert.ok(Object.isFrozen(start));
  assert.ok(Object.isFrozen(pacing.step(start, 50)));
});

test('createPacer：不在清單上的邊長改用最接近的一級', () => {
  assert.equal(pacing.createPacer(500).side, 512);
  assert.equal(pacing.createPacer(10).side, Math.min(...pacing.SIDES));
  assert.equal(pacing.createPacer(9999).side, pacing.FULL_SIDE);
});

test('inputSize：照影像的長寬比決定實際的寬高，都是 32 的倍數，像素數和正方形差不多', () => {
  assert.deepEqual(pacing.inputSize(384, 9 / 16), { width: 288, height: 512 });
  assert.deepEqual(pacing.inputSize(384, 16 / 9), { width: 512, height: 288 });
  assert.deepEqual(pacing.inputSize(640, 1), { width: 640, height: 640 });
  pacing.SIDES.forEach((side) => {
    [9 / 16, 3 / 4, 1, 4 / 3, 16 / 9].forEach((aspect) => {
      const { width, height } = pacing.inputSize(side, aspect);
      assert.equal(width % 32, 0, `${side} ${aspect}`);
      assert.equal(height % 32, 0, `${side} ${aspect}`);
      const area = (width * height) / (side * side);
      assert.ok(area > 0.85 && area < 1.2, `${side} ${aspect}: ${width}×${height}`);
      assert.ok(Math.abs(width / height / aspect - 1) < 0.12, `${side} ${aspect}: ${width}×${height}`);
    });
  });
});

test('inputSize：太扁的畫面會被限制在 2:1 左右；不合理的長寬比當成正方形；結果不可修改', () => {
  const wide = pacing.inputSize(384, 10);
  assert.ok(wide.width / wide.height <= 2.2);
  const tall = pacing.inputSize(384, 0.01);
  assert.ok(tall.height / tall.width <= 2.2);
  assert.deepEqual(pacing.inputSize(384, Number.NaN), { width: 384, height: 384 });
  assert.deepEqual(pacing.inputSize(384, 0), { width: 384, height: 384 });
  assert.ok(Object.isFrozen(pacing.inputSize(384, 1)));
  assert.deepEqual(pacing.FULL_SIZE, { width: 640, height: 640 });
});
