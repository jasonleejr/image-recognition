/**
 * DETR 系列偵測模型（D-FINE、RT-DETR、RF-DETR）的輸出解碼。
 *
 * 為什麼不用 Transformers.js 內建的 pipeline('object-detection')？
 * 內建後處理是為「原始 DETR」寫的：對每個候選框做 softmax，並把最後一個類別當成「背景」丟掉。
 * D-FINE 用 sigmoid（focal loss）訓練、沒有背景類別，套用那套邏輯會：
 *   1. 永遠偵測不到 COCO 的最後一類「牙刷」；
 *   2. 把 80 類的分數互相壓低，信心度失真。
 * 這裡照 D-FINE / RT-DETR 官方的作法：sigmoid → 在「候選框 × 類別」中取分數最高的前 K 個。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { detr: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const sigmoid = (x) => 1 / (1 + Math.exp(-x));
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  /**
   * @typedef {{ classIndex: number, score: number, bbox: [number, number, number, number] }} DecodedBox
   * bbox 為 [x, y, 寬, 高]，單位是原圖像素，與畫面繪製程式（stage.drawBox）相同。
   */

  function assertShape(logits, boxes, numQueries, numClasses) {
    if (!Number.isInteger(numQueries) || numQueries < 1 || !Number.isInteger(numClasses) || numClasses < 1) {
      throw new RangeError('候選框數與類別數必須是正整數');
    }
    if (!logits || logits.length !== numQueries * numClasses) {
      throw new RangeError('logits 長度與候選框數 × 類別數不符');
    }
    if (!boxes || boxes.length !== numQueries * 4) {
      throw new RangeError('boxes 長度與候選框數 × 4 不符');
    }
  }

  /**
   * 把模型輸出的「中心點 + 寬高（0~1 的比例）」轉成原圖像素的 [x, y, w, h]，並裁在圖片範圍內。
   * @param {ArrayLike<number>} boxes
   * @param {number} query
   * @param {number} width
   * @param {number} height
   * @returns {[number, number, number, number]}
   */
  function toPixelBox(boxes, query, width, height) {
    const offset = query * 4;
    const [cx, cy, w, h] = [boxes[offset], boxes[offset + 1], boxes[offset + 2], boxes[offset + 3]];
    const x1 = clamp((cx - w / 2) * width, 0, width);
    const y1 = clamp((cy - h / 2) * height, 0, height);
    const x2 = clamp((cx + w / 2) * width, 0, width);
    const y2 = clamp((cy + h / 2) * height, 0, height);
    return [x1, y1, x2 - x1, y2 - y1];
  }

  /**
   * @param {{
   *   logits: ArrayLike<number>, boxes: ArrayLike<number>,
   *   numQueries: number, numClasses: number,
   *   width: number, height: number,
   *   maxResults: number, minScore: number,
   * }} input
   * @returns {DecodedBox[]} 依分數由高到低排序
   */
  function decode(input) {
    const { logits, boxes, numQueries, numClasses, width, height, maxResults, minScore } = input;
    assertShape(logits, boxes, numQueries, numClasses);
    if (!(width > 0) || !(height > 0)) {
      throw new RangeError('影像寬高必須大於 0');
    }
    const limit = Math.max(0, Math.floor(maxResults));
    const candidates = [];
    for (let i = 0; i < logits.length; i += 1) {
      const score = sigmoid(logits[i]);
      if (score >= minScore) {
        candidates.push({ index: i, score });
      }
    }
    return candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ index, score }) => {
        const query = Math.floor(index / numClasses);
        return { classIndex: index % numClasses, score, bbox: toPixelBox(boxes, query, width, height) };
      })
      .filter((d) => d.bbox[2] > 0 && d.bbox[3] > 0);
  }

  /**
   * Transformers.js 開放詞彙偵測輸出的 { xmin, ymin, xmax, ymax } 轉成 [x, y, w, h]。
   * @param {{ xmin: number, ymin: number, xmax: number, ymax: number }} box
   * @returns {[number, number, number, number]}
   */
  function cornersToBbox(box) {
    const values = [box && box.xmin, box && box.ymin, box && box.xmax, box && box.ymax];
    if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new TypeError('偵測框座標必須是有限數值');
    }
    const [xmin, ymin, xmax, ymax] = values;
    return [Math.min(xmin, xmax), Math.min(ymin, ymax), Math.abs(xmax - xmin), Math.abs(ymax - ymin)];
  }

  /**
   * 特徵模型的輸出取第一個向量：pooler_output 是 [1, D]；last_hidden_state 是 [1, N, D]，取 CLS（第 0 個 token）。
   * @param {{ data: ArrayLike<number>, dims: number[] }} tensor
   * @returns {Float32Array}
   */
  function firstVector(tensor) {
    if (!tensor || !Array.isArray(tensor.dims) || tensor.dims.length < 2) {
      throw new TypeError('特徵輸出的形狀不正確');
    }
    const dim = tensor.dims[tensor.dims.length - 1];
    if (!Number.isInteger(dim) || dim < 1 || tensor.data.length < dim) {
      throw new RangeError('特徵輸出的維度不正確');
    }
    return Float32Array.from(Array.prototype.slice.call(tensor.data, 0, dim));
  }

  return Object.freeze({ decode, toPixelBox, cornersToBbox, firstVector });
});
