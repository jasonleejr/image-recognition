/**
 * 量「畫面上的一塊東西，在前後兩格之間移動了多少」（區塊比對）。
 *
 * 用途：模型每秒只能辨識幾次，但攝影機每秒有 30 格。兩次辨識之間，用這裡量到的移動讓框跟著物體走
 * （js/core/tracks.js），框看起來就是黏在物體上的，而不是每辨識完一次才跳一下。
 *
 * 做法：把畫面縮成很小的灰階圖（長邊 160 點左右），在框裡取一些取樣點，試每一個可能的位移，
 * 找前後兩格亮度差總和（SAD）最小的那個；再用相鄰位移的差做拋物線內插，量到小數點以下。
 * 全部是純函式，不碰畫布；縮圖與讀像素在 js/app/box-tracker.js。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { motion: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RGBA = 4;
  /** 亮度的整數權重（R、G、B 加起來是 256，之後右移 8 位）。 */
  const LUMA_R = 77;
  const LUMA_G = 150;
  const LUMA_B = 29;
  /** 只用框中間的這個比例取樣：邊緣常常是背景，會把框拉向背景的移動。 */
  const INNER = 0.8;
  /** 取樣範圍至少要這麼寬（像素），太小量不準。 */
  const MIN_SPAN = 4;
  /** 取樣點的平均亮度起伏低於這個值（0–255）就當成沒有紋理（白牆、天空），量不出移動。 */
  const MIN_CONTRAST = 3;
  /** 每移動一個像素，每個取樣點加這麼多的差：差不多一樣好的時候，選移動比較小的。 */
  const SHIFT_PENALTY = 0.15;
  /** 整張畫面中間這個比例的區域，用來量鏡頭本身的移動。 */
  const CENTRAL = 0.7;
  const ZERO = Object.freeze({ dx: 0, dy: 0, confidence: 0 });

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  /**
   * canvas 的 RGBA 轉成灰階（亮度，0–255）。
   * @param {ArrayLike<number>} rgba 長度必須是 width × height × 4
   * @param {number} width
   * @param {number} height
   * @returns {Uint8Array}
   */
  function toGray(rgba, width, height) {
    const size = width * height;
    if (!rgba || rgba.length !== size * RGBA) {
      throw new Error('像素資料長度與影像尺寸不符');
    }
    const out = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) {
      const p = i * RGBA;
      out[i] = (rgba[p] * LUMA_R + rgba[p + 1] * LUMA_G + rgba[p + 2] * LUMA_B) >> 8;
    }
    return out;
  }

  /** @returns {[number, number, number, number]} 整張畫面中間的一大塊 [x, y, w, h] */
  function centralBox(width, height) {
    const inset = (1 - CENTRAL) / 2;
    return [width * inset, height * inset, width * CENTRAL, height * CENTRAL];
  }

  /** 在 [from, to] 之間平均取 count 個整數座標。 */
  function samplePositions(from, to, count) {
    return Array.from({ length: count }, (_, i) => Math.round(from + ((to - from) * (i + 0.5)) / count));
  }

  /**
   * 取樣點的位置：框的中間部分，而且位移之後仍在畫面裡。
   * @returns {{ xs: number[], ys: number[] } | null} 範圍太小時回傳 null
   */
  function sampleGrid(width, height, [x, y, w, h], range, [ox, oy], grid) {
    const inset = (1 - INNER) / 2;
    const x0 = Math.max(x + w * inset, Math.max(0, range - ox));
    const x1 = Math.min(x + w * (1 - inset), width - 1 - Math.max(0, ox + range));
    const y0 = Math.max(y + h * inset, Math.max(0, range - oy));
    const y1 = Math.min(y + h * (1 - inset), height - 1 - Math.max(0, oy + range));
    if (!(x1 - x0 >= MIN_SPAN) || !(y1 - y0 >= MIN_SPAN)) {
      return null;
    }
    return { xs: samplePositions(x0, x1, grid), ys: samplePositions(y0, y1, grid) };
  }

  /** 取樣點亮度的平均起伏（與平均值的差的平均）。 */
  function contrastOf(image, width, { xs, ys }) {
    const values = ys.flatMap((py) => xs.map((px) => image[py * width + px]));
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    return values.reduce((sum, v) => sum + Math.abs(v - mean), 0) / values.length;
  }

  /** 位移 (dx, dy) 時，所有取樣點在前後兩格的亮度差總和。 */
  function sadAt(prev, next, width, { xs, ys }, dx, dy) {
    let sum = 0;
    for (let j = 0; j < ys.length; j += 1) {
      const rowPrev = ys[j] * width;
      const rowNext = (ys[j] + dy) * width;
      for (let i = 0; i < xs.length; i += 1) {
        sum += Math.abs(prev[rowPrev + xs[i]] - next[rowNext + xs[i] + dx]);
      }
    }
    return sum;
  }

  /** 用最低點左右兩邊的差做拋物線內插，回傳 -0.5～0.5 的修正量；完全對上（差是 0）時不需要修正。 */
  function subPixel(before, best, after) {
    const curve = before - 2 * best + after;
    return best > 0 && curve > 0 ? clamp((before - after) / (2 * curve), -0.5, 0.5) : 0;
  }

  /**
   * 估計框裡的東西從 prev 到 next 移動了多少。
   * @param {Uint8Array} prev 前一格的灰階圖
   * @param {Uint8Array} next 這一格的灰階圖（尺寸相同）
   * @param {number} width
   * @param {number} height
   * @param {number[]} box 灰階圖座標的 [x, y, w, h]
   * @param {{ range?: number, grid?: number, origin?: number[] }} [options]
   *   range：往每個方向最多找幾個像素；grid：每邊取幾個取樣點；
   *   origin：從哪個位移附近開始找（先量整張畫面的移動，再在它附近量每個框，範圍就可以很小）
   * @returns {{ dx: number, dy: number, confidence: number }} 位移（像素，可以有小數）與 0～1 的信心；
   *   量不出來（沒有紋理、框太小或超出畫面）時是 { dx: 0, dy: 0, confidence: 0 }
   */
  function estimateShift(prev, next, width, height, box, { range = 6, grid = 8, origin = [0, 0] } = {}) {
    const size = width * height;
    if (!prev || !next || prev.length !== size || next.length !== size || !Array.isArray(box) || !box.every(Number.isFinite)) {
      return ZERO;
    }
    const start = [Math.round(origin[0]) || 0, Math.round(origin[1]) || 0];
    const samples = sampleGrid(width, height, box, range, start, grid);
    if (!samples) {
      return ZERO;
    }
    const contrast = contrastOf(prev, width, samples);
    if (contrast < MIN_CONTRAST) {
      return ZERO;
    }
    const count = samples.xs.length * samples.ys.length;
    const span = 2 * range + 1;
    const table = new Float64Array(span * span);
    let bestIndex = 0;
    let bestCost = Infinity;
    for (let j = 0; j < span; j += 1) {
      for (let i = 0; i < span; i += 1) {
        const dx = i - range;
        const dy = j - range;
        const sad = sadAt(prev, next, width, samples, start[0] + dx, start[1] + dy);
        table[j * span + i] = sad;
        const cost = sad + SHIFT_PENALTY * count * (Math.abs(dx) + Math.abs(dy));
        if (cost < bestCost) {
          bestCost = cost;
          bestIndex = j * span + i;
        }
      }
    }
    const bi = bestIndex % span;
    const bj = Math.floor(bestIndex / span);
    const best = table[bestIndex];
    const fineX = bi > 0 && bi < span - 1 ? subPixel(table[bestIndex - 1], best, table[bestIndex + 1]) : 0;
    const fineY = bj > 0 && bj < span - 1 ? subPixel(table[bestIndex - span], best, table[bestIndex + span]) : 0;
    // 最好的位移上還剩多少差，和這塊區域本身的明暗起伏比：剩得少代表真的對上了
    const confidence = clamp(1 - best / count / contrast, 0, 1);
    return { dx: start[0] + bi - range + fineX, dy: start[1] + bj - range + fineY, confidence };
  }

  return Object.freeze({ toGray, centralBox, estimateShift });
});
