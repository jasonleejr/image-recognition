/**
 * 物件偵測結果的純函式處理：過濾、統計、鏡像、配色與格式化。
 * 所有函式都不會修改傳入的資料。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./labels'));
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { detection: factory(root.VisionCore.labels) });
  }
})(typeof self !== 'undefined' ? self : this, function (labels) {
  'use strict';

  const HUE_RANGE = 360;
  const SATURATION = 85;
  const LIGHTNESS = 55;
  const EMPTY_SUMMARY = '未偵測到物件';

  /**
   * @typedef {{ class: string, score: number, bbox: number[] }} Detection
   */

  /**
   * @param {Detection[]} predictions
   * @param {number} minScore 0～1 之間的門檻
   * @returns {Detection[]}
   */
  function filterDetections(predictions, minScore) {
    if (!Number.isFinite(minScore) || minScore < 0 || minScore > 1) {
      throw new RangeError('信心門檻必須介於 0 與 1 之間');
    }
    if (!Array.isArray(predictions)) {
      return [];
    }
    return predictions.filter((p) => p && typeof p.score === 'number' && p.score >= minScore);
  }

  /**
   * @param {Detection[]} detections
   * @returns {{ label: string, name: string, count: number }[]}
   */
  function countByClass(detections) {
    const counts = detections.reduce((acc, d) => ({ ...acc, [d.class]: (acc[d.class] || 0) + 1 }), {});
    return Object.keys(counts)
      .map((label) => ({ label, name: labels.toChinese(label), count: counts[label] }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }

  /**
   * @param {{ name: string, count: number }[]} counts
   * @returns {string}
   */
  function summarizeCounts(counts) {
    if (!counts.length) {
      return EMPTY_SUMMARY;
    }
    return counts.map((c) => `${c.name}×${c.count}`).join('、');
  }

  /**
   * 將 [x, y, w, h] 方框依畫面寬度左右翻轉（用於自拍鏡像畫面）。
   * @param {number[]} bbox
   * @param {number} width
   * @returns {number[]}
   */
  function mirrorBox(bbox, width) {
    const [x, y, w, h] = bbox;
    return [width - x - w, y, w, h];
  }

  /**
   * 依類別名稱算出固定的顏色，讓同類別的框永遠同色。
   * @param {string} label
   * @returns {string}
   */
  function colorForLabel(label) {
    let hash = 0;
    for (const ch of String(label)) {
      hash = (hash * 31 + ch.codePointAt(0)) % 100003;
    }
    const hue = (hash * 47) % HUE_RANGE;
    return `hsl(${hue}, ${SATURATION}%, ${LIGHTNESS}%)`;
  }

  /**
   * @param {number} score 0～1
   * @returns {string} 例如 "88%"
   */
  function formatPercent(score) {
    const safe = Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
    return `${Math.round(safe * 100)}%`;
  }

  return Object.freeze({
    filterDetections,
    countByClass,
    summarizeCounts,
    mirrorBox,
    colorForLabel,
    formatPercent,
    EMPTY_SUMMARY,
  });
});
