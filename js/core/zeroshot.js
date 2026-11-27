/**
 * SigLIP 2 零樣本分類的分數計算（不依賴 DOM，可在 Node 測試）。
 *
 * 影像與文字分開由兩個模型（vision / text）算出特徵，這裡照 SigLIP 的定義合起來：
 *   分數 = sigmoid( exp(logit_scale) × cos(影像特徵, 文字特徵) + logit_bias )
 * exp(logit_scale) 與 logit_bias 是訓練出來的常數，存在 catalog（取自合併版 ONNX 計算圖裡 logits_per_image 前的
 * Mul 與 Add 常數）。每個類別各自打分，所以分數加起來不一定是 1。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { zeroshot: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * @param {ArrayLike<number>} vector
   * @returns {Float32Array} 長度為 1 的新向量（不修改輸入）
   */
  function unit(vector) {
    let sum = 0;
    for (let i = 0; i < vector.length; i += 1) {
      sum += vector[i] * vector[i];
    }
    const norm = Math.sqrt(sum);
    if (!Number.isFinite(norm) || norm === 0) {
      throw new RangeError('特徵向量長度為 0 或不是有限數值');
    }
    return Float32Array.from(vector, (v) => v / norm);
  }

  /**
   * 把模型輸出的 [N, D] 平面資料切成 N 個單位向量。
   * @param {ArrayLike<number>} data
   * @param {number[]} dims
   * @returns {Float32Array[]}
   */
  function rowsOf(data, dims) {
    const [count, dim] = dims;
    if (!Number.isInteger(count) || !Number.isInteger(dim) || count < 1 || dim < 1 || data.length < count * dim) {
      throw new RangeError('文字特徵的形狀不正確');
    }
    return Array.from({ length: count }, (_, i) => unit(Array.prototype.slice.call(data, i * dim, (i + 1) * dim)));
  }

  /**
   * @param {ArrayLike<number>} imageVector 影像特徵（未正規化也可以）
   * @param {Float32Array[]} textRows rowsOf() 的結果
   * @param {{ scale: number, bias: number }} calibration scale 是 exp(logit_scale)
   * @returns {number[]} 每個類別的分數（0–1），順序與 textRows 相同
   */
  function scores(imageVector, textRows, { scale, bias }) {
    if (!Number.isFinite(scale) || !Number.isFinite(bias)) {
      throw new RangeError('SigLIP 的 scale / bias 設定不正確');
    }
    const image = unit(imageVector);
    return textRows.map((row) => {
      if (row.length !== image.length) {
        throw new RangeError('影像與文字特徵的維度不同');
      }
      let cos = 0;
      for (let i = 0; i < row.length; i += 1) {
        cos += row[i] * image[i];
      }
      return 1 / (1 + Math.exp(-(scale * cos + bias)));
    });
  }

  return Object.freeze({ unit, rowsOf, scores });
});
