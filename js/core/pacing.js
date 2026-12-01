/**
 * 攝影機即時辨識的「輸入大小」調節：依每次辨識實際花的時間，決定下一次把畫面縮成多大再交給模型。
 *
 * 為什麼需要：D-FINE 原本固定吃 640×640。實測（2026-11-28，D-FINE-N，單一執行緒的 CPU）640 要 1055 毫秒、
 * 480 要 658、320 要 385；顯示卡上 640 要 296、416 要 128、320 要 104。輸入小一半，速度快兩到三倍，
 * 代價是小的物體比較容易漏掉——所以只有攝影機連續辨識時才縮；圖片與暫停的畫面一律用原本的 640（FULL_SIDE）。
 *
 * 做法：算最近幾次耗時的移動平均，超過目標就縮一級、遠低於目標就放大一級；
 * 中間留一段不動的區間，換尺寸後第一次不算（顯示卡換輸入大小時要重新準備，一定特別慢），避免來回跳。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { pacing: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * 可以用的輸入邊長，由小到大；都是 32 的倍數（D-FINE 最粗的特徵圖是輸入的 1/32）。
   * 最小只到 384：實測 320 時每個物體的分數掉很多（街景照片上由 90% 上下掉到 50～70%），
   * 偵測到的東西明顯變少，而速度只比 384 快兩成左右，不划算——使用者要的是認得出更多東西。
   */
  const SIDES = Object.freeze([384, 448, 512, 576, 640]);
  /** 模型訓練時的輸入邊長：圖片與暫停的畫面用這個，最準。 */
  const FULL_SIDE = 640;
  /** 圖片與暫停的畫面交給模型的大小：和訓練時一樣壓成 640×640（這個做法在 COCO 照片上實測過）。 */
  const FULL_SIZE = Object.freeze({ width: FULL_SIDE, height: FULL_SIDE });
  /** 模型輸入的寬高都必須是這個數的倍數。 */
  const STRIDE = 32;
  /** 輸入的寬高最多差到幾倍：16:9 是 1.78，比這更扁的畫面當成 2。 */
  const MAX_ASPECT = 2;
  /** 攝影機每次辨識希望不超過多久（毫秒）：大約每秒 10 次，配合框的追蹤看起來就是即時的。 */
  const TARGET_MS = 90;
  /** 平均耗時超過目標的這個倍數就縮一級。 */
  const SLOW_RATIO = 1.25;
  /** 超過這個倍數代表差很多，一次縮兩級。 */
  const VERY_SLOW_RATIO = 2.5;
  /**
   * 平均耗時低於目標的這個倍數才放大一級。放大一級運算量最多變 1.36 倍（384→448），
   * 0.55 × 1.36 ≈ 0.75，放大後仍低於目標，不會馬上又縮回來。
   */
  const FAST_RATIO = 0.55;
  /** 至少累積幾次耗時才做決定。 */
  const MIN_SAMPLES = 3;
  /** 移動平均裡，舊的平均佔多少。 */
  const SMOOTHING = 0.5;
  /** 換尺寸後略過幾次耗時不計。 */
  const SKIP_AFTER_CHANGE = 1;
  /**
   * 已經縮到最小、平均耗時仍超過目標的這個倍數（約每秒 3.7 次以下）時，畫面上建議換較輕的模型：
   * 輸入不能再縮了，只有換模型才會明顯變快（2026-12-01 實測 i7-8650U 內顯、輸入 384：
   * D-FINE-M 每秒 1.7 次、D-FINE-S 3.2 次、自己訓練的模型 7.2 次）。
   */
  const TOO_SLOW_RATIO = 3;

  /** @param {number} side @returns {number} 清單上最接近的一級 */
  function nearestSide(side) {
    const wanted = Number.isFinite(side) ? side : FULL_SIDE;
    return SIDES.reduce((best, candidate) => (Math.abs(candidate - wanted) < Math.abs(best - wanted) ? candidate : best), SIDES[0]);
  }

  /**
   * @typedef {{ side: number, averageMs: number, samples: number, skip: number }} Pacer
   * side：目前的輸入邊長；averageMs／samples：這個邊長累積的平均耗時與次數；skip：還要略過幾次耗時
   */

  /** @param {number} side 起始邊長（不在清單上就用最接近的一級） @returns {Readonly<Pacer>} */
  function createPacer(side) {
    return Object.freeze({ side: nearestSide(side), averageMs: 0, samples: 0, skip: 0 });
  }

  /**
   * 第一次辨識之前還不知道這台裝置多快，先依裝置種類猜一個起點，之後由 step 調整。
   * @param {{ constrained?: boolean, device?: 'webgpu'|'wasm' }} [env] constrained：手機、平板或記憶體少的電腦
   * @returns {number}
   */
  function initialSide({ constrained = false, device = 'wasm' } = {}) {
    if (constrained) {
      return device === 'webgpu' ? 448 : SIDES[0];
    }
    return device === 'webgpu' ? FULL_SIDE : 448;
  }

  /**
   * 把「等面積的正方形邊長」換成實際交給模型的寬高：長寬比照影像本身，寬高都是 32 的倍數。
   * 例：直拿的手機畫面是 9:16，邊長 384 → 288×512，像素數和 384×384 一樣。
   *
   * 為什麼：把 9:16 的畫面硬壓成正方形，每個物體都被拉寬成 1.8 倍。實測（2026-11-28，同一張直的街景）
   * D-FINE-N 用 384×384 找到 6 個物件、用 288×512 找到 18 個，花的時間差不多（323 對 351 毫秒）；
   * D-FINE-S 是 10 對 11 個。只用在攝影機連續辨識；圖片與暫停的畫面用 FULL_SIZE。
   * @param {number} side 等面積的正方形邊長（不在清單上就用最接近的一級）
   * @param {number} aspect 影像的寬 ÷ 高；不是正數就當成正方形
   * @returns {Readonly<{ width: number, height: number }>}
   */
  function inputSize(side, aspect) {
    const base = nearestSide(side);
    const ratio = Number.isFinite(aspect) && aspect > 0 ? Math.min(MAX_ASPECT, Math.max(1 / MAX_ASPECT, aspect)) : 1;
    const snap = (value) => Math.max(STRIDE, Math.round(value / STRIDE) * STRIDE);
    return Object.freeze({ width: snap(base * Math.sqrt(ratio)), height: snap(base / Math.sqrt(ratio)) });
  }

  /**
   * 回報一次辨識花的時間，得到下一次要用的狀態。
   * @param {Readonly<Pacer>} state
   * @param {number} latencyMs 這次辨識花的時間（毫秒）；不是正數就忽略
   * @param {{ targetMs?: number }} [options]
   * @returns {Readonly<Pacer>}
   */
  function step(state, latencyMs, { targetMs = TARGET_MS } = {}) {
    if (!Number.isFinite(latencyMs) || latencyMs <= 0) {
      return state;
    }
    if (state.skip > 0) {
      return Object.freeze({ ...state, skip: state.skip - 1 });
    }
    const averageMs = state.samples === 0 ? latencyMs : state.averageMs * SMOOTHING + latencyMs * (1 - SMOOTHING);
    const samples = state.samples + 1;
    const index = SIDES.indexOf(state.side);
    const moveTo = (nextIndex) => Object.freeze({ side: SIDES[nextIndex], averageMs: 0, samples: 0, skip: SKIP_AFTER_CHANGE });
    if (samples >= MIN_SAMPLES && averageMs > targetMs * SLOW_RATIO && index > 0) {
      return moveTo(Math.max(0, index - (averageMs > targetMs * VERY_SLOW_RATIO ? 2 : 1)));
    }
    if (samples >= MIN_SAMPLES && averageMs < targetMs * FAST_RATIO && index < SIDES.length - 1) {
      return moveTo(index + 1);
    }
    return Object.freeze({ ...state, averageMs, samples });
  }

  /**
   * 輸入已經縮到最小、累積夠多次、平均仍遠超過目標：這個模型在這台裝置上跟不上攝影機，該建議換較輕的模型。
   * @param {Readonly<Pacer> | null} state
   * @param {{ targetMs?: number }} [options]
   * @returns {boolean}
   */
  function isTooSlow(state, { targetMs = TARGET_MS } = {}) {
    return Boolean(state) && state.side === SIDES[0] && state.samples >= MIN_SAMPLES && state.averageMs > targetMs * TOO_SLOW_RATIO;
  }

  return Object.freeze({ SIDES, FULL_SIDE, FULL_SIZE, TARGET_MS, createPacer, initialSide, inputSize, step, isTooSlow });
});
