'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tracks = require('../js/core/tracks');

const cup = (bbox, score = 0.9) => ({ class: 'cup', score, bbox });
const close = (actual, expected, tolerance = 0.01) =>
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= tolerance, `[${actual}] 應該接近 [${expected}]`));

/** 先建立一個已經完全顯示（淡入結束）的框，回傳狀態與「現在」的時間。 */
function settled(bbox = [100, 100, 50, 50]) {
  const state = tracks.reconcile(tracks.createState(), [cup(bbox)], 0);
  return { state, now: tracks.FADE_IN_MS + tracks.GLIDE_MS };
}

test('一開始沒有任何框', () => {
  assert.deepEqual([...tracks.displayed(tracks.createState(), 0)], []);
});

test('新偵測到的物體淡入：剛出現時透明，過了淡入時間完全顯示，位置就是偵測到的位置', () => {
  const state = tracks.reconcile(tracks.createState(), [cup([10, 10, 50, 50])], 1000);
  const [born] = tracks.displayed(state, 1000);
  assert.equal(born.alpha, 0);
  const [half] = tracks.displayed(state, 1000 + tracks.FADE_IN_MS / 2);
  assert.ok(half.alpha > 0.3 && half.alpha < 0.7);
  const [shown] = tracks.displayed(state, 1000 + tracks.FADE_IN_MS);
  assert.equal(shown.alpha, 1);
  assert.deepEqual(shown.bbox, [10, 10, 50, 50]);
  assert.equal(shown.class, 'cup');
  assert.equal(shown.score, 0.9);
});

test('shift：兩次辨識之間，框跟著量到的移動走', () => {
  const { state, now } = settled();
  const moved = tracks.shift(state, () => [5, -3], [5, -3]);
  close(tracks.displayed(moved, now)[0].bbox, [105, 97, 50, 50]);
});

test('shift：量不出某個框的移動（回傳 null）時，跟著整個畫面的移動走', () => {
  const { state, now } = settled();
  const moved = tracks.shift(state, () => null, [8, 2]);
  close(tracks.displayed(moved, now)[0].bbox, [108, 102, 50, 50]);
});

test('補上辨識花掉的時間：辨識期間物體移動了 20，結果回來時框不會跳回舊位置', () => {
  const { state, now } = settled([100, 100, 50, 50]);
  // 開始辨識（拍下畫面）→ 辨識期間物體往右移了 20 → 結果回來，是拍下那一刻的位置（比原本準一點：102）
  const captured = tracks.markCapture(state);
  const during = tracks.shift(captured, () => [20, 0], [0, 0]);
  const after = tracks.reconcile(during, [cup([102, 100, 50, 50])], now);
  const [shown] = tracks.displayed(after, now);
  // 結果剛回來的那一格：畫面上的框還在原地（120），不會閃一下
  close(shown.bbox, [120, 100, 50, 50]);
  // 滑完之後停在「拍下時的位置 + 之後的移動」= 122
  close(tracks.displayed(after, now + tracks.GLIDE_MS)[0].bbox, [122, 100, 50, 50]);
  // 還是同一個框
  assert.equal(shown.id, tracks.displayed(state, now)[0].id);
});

test('辨識期間鏡頭在移動：新出現的物體也補上整個畫面的移動', () => {
  const captured = tracks.markCapture(tracks.createState());
  const panned = tracks.shift(tracks.shift(captured, () => null, [20, 0]), () => null, [10, 5]);
  const state = tracks.reconcile(panned, [cup([200, 50, 40, 40])], 500);
  close(tracks.displayed(state, 500 + tracks.FADE_IN_MS)[0].bbox, [230, 55, 40, 40]);
});

test('markCapture：重新開始累計移動，上一輪的移動不會被補兩次', () => {
  const { state, now } = settled([100, 100, 50, 50]);
  const firstRound = tracks.shift(tracks.markCapture(state), () => [20, 0], [0, 0]);
  const secondRound = tracks.markCapture(firstRound);
  const after = tracks.reconcile(secondRound, [cup([120, 100, 50, 50])], now);
  close(tracks.displayed(after, now + tracks.GLIDE_MS)[0].bbox, [120, 100, 50, 50]);
});

test('偶爾漏掉一次不會閃：短時間內沒偵測到，框留在原地；超過保留時間才淡出、最後移除', () => {
  const { state } = settled();
  const soon = tracks.HOLD_MS - 20;
  const held = tracks.reconcile(state, [], soon);
  assert.equal(tracks.displayed(held, soon).length, 1);
  assert.equal(tracks.displayed(held, soon)[0].alpha, 1);

  const late = tracks.HOLD_MS + 20;
  const gone = tracks.reconcile(held, [], late);
  const fading = tracks.displayed(gone, late + tracks.FADE_OUT_MS / 2);
  assert.equal(fading.length, 1);
  assert.ok(fading[0].alpha > 0.3 && fading[0].alpha < 0.7);
  assert.equal(tracks.displayed(gone, late + tracks.FADE_OUT_MS).length, 0);
  // 淡出結束後，下一次整理就從狀態裡移除
  const cleaned = tracks.reconcile(gone, [], late + tracks.FADE_OUT_MS + 1);
  assert.equal(cleaned.tracks.length, 0);
});

test('正在淡出的框又被偵測到：沿用同一個框，不會多出一個', () => {
  const { state, now } = settled();
  const late = now + tracks.HOLD_MS + 20;
  const gone = tracks.reconcile(state, [], late);
  const back = tracks.reconcile(gone, [cup([101, 100, 50, 50])], late + 30);
  const shown = tracks.displayed(back, late + 30 + tracks.FADE_OUT_MS);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].id, tracks.displayed(state, now)[0].id);
  assert.equal(shown[0].alpha, 1);
});

test('類別不同或離太遠就是不同的物體；每個舊框只會配給一個新結果', () => {
  const { state, now } = settled([100, 100, 50, 50]);
  const firstId = tracks.displayed(state, now)[0].id;
  const next = tracks.reconcile(
    state,
    [cup([102, 100, 50, 50]), cup([104, 100, 50, 50], 0.8), { class: 'bottle', score: 0.7, bbox: [100, 100, 50, 50] }, cup([500, 400, 50, 50])],
    now,
  );
  const shown = tracks.displayed(next, now + tracks.FADE_IN_MS + tracks.GLIDE_MS);
  assert.equal(shown.length, 4);
  assert.equal(shown.filter((t) => t.id === firstId).length, 1);
  assert.equal(new Set(shown.map((t) => t.id)).size, 4);
});

test('格式不對的偵測結果直接略過，不會讓畫面壞掉', () => {
  const state = tracks.reconcile(
    tracks.createState(),
    [cup([1, 2, 3]), { class: 'cup', score: 0.9, bbox: [0, 0, Number.NaN, 5] }, null, cup([10, 10, 20, 20])],
    0,
  );
  assert.equal(state.tracks.length, 1);
});

test('狀態不可被修改：每個函式都回傳新的狀態', () => {
  const { state, now } = settled();
  assert.ok(Object.isFrozen(state) && Object.isFrozen(state.tracks) && Object.isFrozen(state.tracks[0]));
  const before = JSON.stringify(state);
  tracks.shift(state, () => [9, 9], [9, 9]);
  tracks.markCapture(state);
  tracks.reconcile(state, [cup([300, 300, 10, 10])], now);
  assert.equal(JSON.stringify(state), before);
  assert.ok(Object.isFrozen(tracks.displayed(state, now)));
});
