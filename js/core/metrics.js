/**
 * 效能量測：以指數移動平均計算平滑的 FPS（每秒辨識次數）。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { metrics: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SMOOTHING = 0.9;
  const MS_PER_SECOND = 1000;

  /** @returns {{ fps: number, lastTime: number | null }} */
  function createFpsMeter() {
    return { fps: 0, lastTime: null };
  }

  /**
   * @param {{ fps: number, lastTime: number | null }} meter
   * @param {number} now 目前時間（毫秒）
   * @param {number} [smoothing] 0（不平滑）～ 1（不更新）之間，不含 1
   * @returns {{ fps: number, lastTime: number }}
   */
  function tickFps(meter, now, smoothing = DEFAULT_SMOOTHING) {
    if (!(smoothing >= 0 && smoothing < 1)) {
      throw new RangeError('平滑係數必須介於 0（含）與 1（不含）之間');
    }
    if (meter.lastTime === null) {
      return { fps: 0, lastTime: now };
    }
    const delta = now - meter.lastTime;
    if (delta <= 0) {
      return { fps: meter.fps, lastTime: now };
    }
    const instant = MS_PER_SECOND / delta;
    const fps = meter.fps === 0 ? instant : meter.fps * smoothing + instant * (1 - smoothing);
    return { fps, lastTime: now };
  }

  return Object.freeze({ createFpsMeter, tickFps });
});
