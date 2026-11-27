/**
 * 畫面尺寸計算：把影像縮到合適大小，並同步縮放偵測框座標。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { geometry: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function assertPositive(value, label) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label}必須是正數`);
    }
  }

  /**
   * 在不放大的前提下，把 width × height 等比例縮到最長邊不超過 maxSide。
   * @param {number} width
   * @param {number} height
   * @param {number} maxSide
   * @returns {{ width: number, height: number, scale: number }}
   */
  function fitWithin(width, height, maxSide) {
    assertPositive(width, '寬度');
    assertPositive(height, '高度');
    assertPositive(maxSide, '最長邊上限');
    const scale = Math.min(1, maxSide / Math.max(width, height));
    return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
  }

  /**
   * @param {number[]} bbox [x, y, w, h]
   * @param {number} scale
   * @returns {number[]}
   */
  function scaleBox(bbox, scale) {
    return bbox.map((v) => v * scale);
  }

  return Object.freeze({ fitWithin, scaleBox });
});
