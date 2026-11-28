/**
 * 直接執行 ONNX 檔（不經 Transformers.js 的前後處理）時用到的純函式，以及記憶體不足的判斷。
 *
 * 用在兩個地方：
 *  - 「影像分類」的 EVA-02-L：它的 ONNX 檔吃「0–255 的 RGB、通道分開排列（NCHW）」，輸出 1000 個 logits，要自己做 softmax 與排序。
 *  - 「物件偵測」的 D-FINE：為了能用比 640 小的輸入（攝影機加速，見 pacing.js），不經函式庫的前處理（它固定縮成 640），
 *    自己把畫面轉成 0–1 的 NCHW（主執行緒在 models.js，背景執行緒在 detect-worker.js）。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { pixels: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CHANNELS = 3;
  const RGBA = 4;
  /** 把 0–255 換成 0–1 的倍率（D-FINE 的前處理：rescale_factor = 1/255，不做正規化）。 */
  const UNIT_SCALE = 1 / 255;
  /** ONNX Runtime / 瀏覽器在記憶體不夠時的錯誤訊息片段。 */
  const OUT_OF_MEMORY = /failed to allocate|out of memory|array buffer allocation failed|memory access out of bounds/i;
  const WORKER_START_FAILURE = /no available backend found|worker not ready|previous call to 'initWasm\(\)' failed/i;

  /**
   * canvas 的 RGBA（逐像素交錯）轉成 RGB 三個平面（NCHW）。
   * @param {ArrayLike<number>} rgba 長度必須是 width × height × 4
   * @param {number} width
   * @param {number} height
   * @param {number} [scale] 每個數值乘上多少：預設 1（維持 0–255，EVA-02 用）；D-FINE 要 0–1，傳 UNIT_SCALE
   * @returns {Float32Array} 長度 3 × width × height：先全部 R，再全部 G，最後全部 B
   */
  function rgbaToPlanar(rgba, width, height, scale = 1) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error('影像尺寸必須是正整數');
    }
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error('倍率必須是正數');
    }
    const plane = width * height;
    if (!rgba || rgba.length !== plane * RGBA) {
      throw new Error('像素資料長度與影像尺寸不符');
    }
    const out = new Float32Array(plane * CHANNELS);
    for (let i = 0; i < plane; i += 1) {
      const p = i * RGBA;
      out[i] = rgba[p] * scale;
      out[plane + i] = rgba[p + 1] * scale;
      out[2 * plane + i] = rgba[p + 2] * scale;
    }
    return out;
  }

  /**
   * softmax 後取機率最高的 k 個。先減去最大值，避免 exp 溢位。
   * @param {ArrayLike<number>} logits
   * @param {number} k
   * @returns {{ index: number, probability: number }[]} 依機率由高到低
   */
  function softmaxTopK(logits, k) {
    if (!logits || logits.length === 0) {
      throw new Error('模型沒有輸出任何分數');
    }
    if (!Number.isInteger(k) || k <= 0) {
      throw new Error('k 必須是正整數');
    }
    const values = Array.from(logits);
    const max = Math.max(...values);
    const exps = values.map((v) => Math.exp(v - max));
    const sum = exps.reduce((a, b) => a + b, 0);
    return exps
      .map((e, index) => ({ index, probability: e / sum }))
      .sort((a, b) => b.probability - a.probability)
      .slice(0, k);
  }

  function messageOf(error) {
    return error instanceof Error ? error.message : String(error || '');
  }

  /** @param {unknown} error */
  function isOutOfMemory(error) {
    return OUT_OF_MEMORY.test(messageOf(error));
  }

  /**
   * ONNX Runtime 的背景 Worker 沒有啟動成功時的訊息。
   * 「no available backend found. ERR: [wasm] [object Event]」是在 headless Edge 158 開啟 proxy 後實際測到的。
   * @param {unknown} error
   */
  function isWorkerStartFailure(error) {
    return WORKER_START_FAILURE.test(messageOf(error));
  }

  return Object.freeze({ UNIT_SCALE, rgbaToPlanar, softmaxTopK, isOutOfMemory, isWorkerStartFailure });
});
