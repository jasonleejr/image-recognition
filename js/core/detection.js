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

  /** 兩個框重疊至少這麼多（IoU），才當成同一個物體。 */
  const GLIDE_MATCH_IOU = 0.2;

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

  /** 舊框與新框配對：同類別、重疊夠多的先配，IoU 高的優先，每個框最多配一次。 @returns {Map<number, number>} 新框索引 → 舊框索引 */
  function matchBoxes(from, to) {
    const pairs = [];
    to.forEach((next, i) => {
      from.forEach((prev, j) => {
        const overlap = next.class === prev.class ? boxIou(prev.bbox, next.bbox) : 0;
        if (overlap >= GLIDE_MATCH_IOU) {
          pairs.push({ i, j, overlap });
        }
      });
    });
    pairs.sort((p, q) => q.overlap - p.overlap);
    const usedFrom = new Set();
    const matches = new Map();
    pairs.forEach(({ i, j }) => {
      if (!matches.has(i) && !usedFrom.has(j)) {
        matches.set(i, j);
        usedFrom.add(j);
      }
    });
    return matches;
  }

  /**
   * 攝影機畫面上，讓框從上一次的位置平滑地滑到這一次的位置，而不是每辨識完一次就跳過去。
   * 同類別而且重疊的框視為同一個物體；新出現的框直接出現，消失的框直接拿掉。
   * @param {{ class: string, score: number, bbox: number[] }[]} from 目前畫在畫面上的框
   * @param {{ class: string, score: number, bbox: number[] }[]} to 最新的辨識結果
   * @param {number} t 0～1：滑了多少（超出範圍會夾住）；用先快後慢的曲線
   * @returns {ReadonlyArray<{ class: string, score: number, bbox: number[] }>}
   */
  function glideDetections(from, to, t) {
    const clamped = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 1;
    const eased = 1 - (1 - clamped) ** 3;
    const matches = matchBoxes(from, to);
    return Object.freeze(
      to.map((next, i) => {
        if (!matches.has(i)) {
          return Object.freeze({ ...next });
        }
        const prev = from[matches.get(i)];
        const bbox = next.bbox.map((value, k) => prev.bbox[k] + (value - prev.bbox[k]) * eased);
        return Object.freeze({ ...next, bbox });
      }),
    );
  }

  return Object.freeze({
    filterDetections,
    countByClass,
    summarizeCounts,
    mirrorBox,
    colorForLabel,
    formatPercent,
    boxIou,
    glideDetections,
    EMPTY_SUMMARY,
  });
});
