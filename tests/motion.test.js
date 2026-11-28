'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const motion = require('../js/core/motion');

const W = 160;
const H = 90;

/** 固定種子的亂數，測試才會每次都一樣。 */
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 一張有紋理的灰階圖：把粗的亂數格子平滑放大，像真的畫面一樣有大塊的明暗。 */
function texture(seed, offsetX = 0, offsetY = 0) {
  const rand = random(seed);
  const cells = 64;
  const grid = Array.from({ length: cells * cells }, () => rand() * 255);
  const at = (gx, gy) => grid[(((gy % cells) + cells) % cells) * cells + (((gx % cells) + cells) % cells)];
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const fx = (x - offsetX) / 5;
      const fy = (y - offsetY) / 5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
      const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
      out[y * W + x] = Math.round(top * (1 - ty) + bottom * ty);
    }
  }
  return out;
}

const BOX = [50, 25, 60, 40];

test('toGray：RGBA 轉成亮度，白是 255、黑是 0、綠比藍亮', () => {
  const rgba = Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
  const gray = motion.toGray(rgba, 2, 2);
  assert.equal(gray.length, 4);
  assert.equal(gray[0], 255);
  assert.equal(gray[1], 0);
  assert.ok(gray[2] > gray[3]);
  assert.throws(() => motion.toGray(rgba, 3, 2), /長度/);
});

test('estimateShift：整張畫面往右 3、往上 2，量出來就是 (3, -2)', () => {
  const prev = texture(7);
  const next = texture(7, 3, -2);
  const shift = motion.estimateShift(prev, next, W, H, BOX, { range: 6 });
  assert.ok(Math.abs(shift.dx - 3) < 0.35, `dx ${shift.dx}`);
  assert.ok(Math.abs(shift.dy + 2) < 0.35, `dy ${shift.dy}`);
  assert.ok(shift.confidence > 0.5);
});

test('estimateShift：沒有移動時是 (0, 0)，信心高', () => {
  const frame = texture(11);
  const shift = motion.estimateShift(frame, frame, W, H, BOX, { range: 6 });
  assert.equal(shift.dx, 0);
  assert.equal(shift.dy, 0);
  assert.ok(shift.confidence > 0.9);
});

test('estimateShift：不到一個像素的移動也量得出來（1.5 像素）', () => {
  const prev = texture(3);
  const next = texture(3, 1.5, 0);
  const shift = motion.estimateShift(prev, next, W, H, BOX, { range: 4 });
  assert.ok(Math.abs(shift.dx - 1.5) < 0.4, `dx ${shift.dx}`);
  assert.ok(Math.abs(shift.dy) < 0.3, `dy ${shift.dy}`);
});

test('estimateShift：沒有紋理的平面（白牆）量不出來，信心是 0、不移動', () => {
  const flat = new Uint8Array(W * H).fill(128);
  const shift = motion.estimateShift(flat, flat, W, H, BOX, { range: 6 });
  assert.deepEqual([shift.dx, shift.dy, shift.confidence], [0, 0, 0]);
});

test('estimateShift：兩張完全不同的畫面（切換場景）信心很低', () => {
  const shift = motion.estimateShift(texture(1), texture(99), W, H, BOX, { range: 6 });
  assert.ok(shift.confidence < 0.35, `confidence ${shift.confidence}`);
});

test('estimateShift：可以指定從哪個位移附近開始找（先量整張畫面，再在附近量每個框）', () => {
  const prev = texture(21);
  const next = texture(21, 9, 4);
  const near = motion.estimateShift(prev, next, W, H, BOX, { range: 2, origin: [8, 4] });
  assert.ok(Math.abs(near.dx - 9) < 0.35, `dx ${near.dx}`);
  assert.ok(Math.abs(near.dy - 4) < 0.35, `dy ${near.dy}`);
  // 不給起點、範圍又太小，就找不到
  const blind = motion.estimateShift(prev, next, W, H, BOX, { range: 2 });
  assert.ok(Math.abs(blind.dx - 9) > 1);
});

test('estimateShift：框貼在邊上、超出畫面、太小或畫面資料不對時不會出錯，回傳不移動', () => {
  const frame = texture(5);
  const zero = { dx: 0, dy: 0, confidence: 0 };
  assert.deepEqual(motion.estimateShift(frame, frame, W, H, [-500, -500, 10, 10], { range: 6 }), zero);
  assert.deepEqual(motion.estimateShift(frame, frame, W, H, [80, 40, 0, 0], { range: 6 }), zero);
  assert.deepEqual(motion.estimateShift(frame, new Uint8Array(10), W, H, BOX, { range: 6 }), zero);
  const edge = motion.estimateShift(frame, frame, W, H, [0, 0, 30, 30], { range: 6 });
  assert.ok(Number.isFinite(edge.dx) && Number.isFinite(edge.dy));
});

test('centralBox：整張畫面中間的一大塊，用來量鏡頭本身的移動', () => {
  const [x, y, w, h] = motion.centralBox(W, H);
  assert.ok(x > 0 && y > 0 && x + w < W && y + h < H);
  assert.ok(w * h > W * H * 0.4);
});
