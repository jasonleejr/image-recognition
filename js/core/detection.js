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

  /**
   * 兩個 [x, y, w, h] 框的 IoU（交集面積 ÷ 聯集面積）。
   * @param {number[]} a
   * @param {number[]} b
   * @returns {number} 0～1
   */
  function boxIou([ax, ay, aw, ah], [bx, by, bw, bh]) {
    const overlapW = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
    const overlapH = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
    const overlap = overlapW * overlapH;
    const union = aw * ah + bw * bh - overlap;
    return union > 0 ? overlap / union : 0;
  }

  /** 兩個框重疊到這個程度（IoU），就當成是同一個物體被框了兩次。 */
  const DUPLICATE_IOU = 0.85;

  /**
   * 拿掉重複的框：幾乎完全重疊的只留分數最高的那一個，不分類別。
   * Objects365 的類別有上下位關係（汽車／跑車／休旅車、鞋子／運動鞋），同一個物體常被兩個類別各框一次；
   * D-FINE 這類模型又沒有去重複的步驟。只是部分重疊的（坐在車裡的人、並排的東西）不受影響。
   * @param {Detection[]} detections
   * @param {number} [minIou] 重疊多少才算重複
   * @returns {Detection[]} 依分數由高到低
   */
  function suppressDuplicates(detections, minIou = DUPLICATE_IOU) {
    if (!Array.isArray(detections)) {
      return [];
    }
    return [...detections]
      .sort((a, b) => b.score - a.score)
      .reduce((kept, d) => (kept.some((k) => boxIou(k.bbox, d.bbox) >= minIou) ? kept : [...kept, d]), []);
  }

  return Object.freeze({
    filterDetections,
    suppressDuplicates,
    countByClass,
    summarizeCounts,
    mirrorBox,
    colorForLabel,
    formatPercent,
    boxIou,
    EMPTY_SUMMARY,
  });
});
