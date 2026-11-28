/**
 * 畫布繪製：把影像畫到畫布上，並疊加偵測框與辨識結果標籤。
 */
(function (root) {
  'use strict';

  const { geometry, detection } = root.VisionCore;

  const MAX_STAGE_SIDE = 1280;
  const CONSTRAINED_STAGE_SIDE = 960;
  const MIN_FONT_PX = 14;
  const FONT_DIVISOR = 45;
  const FONT_FAMILY = 'system-ui, "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  const BANNER_BG = 'rgba(15, 23, 42, 0.72)';
  const LABEL_TEXT = '#ffffff';

  /**
   * @param {HTMLCanvasElement} canvas
   */
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ constrained?: boolean }} [options] constrained：手機、平板——畫布最長邊改成 960，每一格要畫的像素少一半左右，
   *   攝影機畫面比較順（手機螢幕上畫面本來就只有 400 點寬左右，看不出差別）
   */
  function createStage(canvas, { constrained = false } = {}) {
    const maxSide = constrained ? CONSTRAINED_STAGE_SIDE : MAX_STAGE_SIDE;
    const ctx = canvas.getContext('2d');
    let view = { width: 0, height: 0, scale: 1, mirrored: false };

    /**
     * 依影像尺寸調整畫布大小。
     * @param {{ width: number, height: number }} sourceSize
     * @param {boolean} mirrored
     */
    function prepare(sourceSize, mirrored) {
      const fit = geometry.fitWithin(sourceSize.width, sourceSize.height, maxSide);
      if (canvas.width !== fit.width || canvas.height !== fit.height) {
        canvas.width = fit.width;
        canvas.height = fit.height;
      }
      view = { ...fit, mirrored };
    }

    /** @param {CanvasImageSource} source */
    function drawFrame(source) {
      ctx.save();
      if (view.mirrored) {
        ctx.translate(view.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(source, 0, 0, view.width, view.height);
      ctx.restore();
    }

    function fontSize() {
      return Math.max(MIN_FONT_PX, Math.round(view.width / FONT_DIVISOR));
    }

    function toStageBox(bbox) {
      const scaled = geometry.scaleBox(bbox, view.scale);
      return view.mirrored ? detection.mirrorBox(scaled, view.width) : scaled;
    }

    /**
     * @param {number[]} bbox 原始影像座標 [x, y, w, h]
     * @param {string} text
     * @param {string} color
     */
    function drawBox(bbox, text, color) {
      const [x, y, w, h] = toStageBox(bbox);
      const size = fontSize();
      const pad = size * 0.35;
      ctx.lineWidth = Math.max(2, size / 6);
      ctx.strokeStyle = color;
      ctx.strokeRect(x, y, w, h);

      ctx.font = `600 ${size}px ${FONT_FAMILY}`;
      const labelWidth = ctx.measureText(text).width + pad * 2;
      const labelHeight = size + pad;
      const labelX = Math.max(0, Math.min(x, view.width - labelWidth));
      const labelY = y - labelHeight < 0 ? y : y - labelHeight;
      ctx.fillStyle = color;
      ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
      ctx.fillStyle = LABEL_TEXT;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, labelX + pad, labelY + labelHeight / 2);
    }

    /**
     * 在左上角顯示大字的辨識結果。
     * @param {string} title
     * @param {string} detail
     */
    function drawBanner(title, detail) {
      const size = Math.round(fontSize() * 1.4);
      const pad = size * 0.5;
      const text = detail ? `${title}  ${detail}` : title;
      ctx.font = `700 ${size}px ${FONT_FAMILY}`;
      const width = ctx.measureText(text).width + pad * 2;
      ctx.fillStyle = BANNER_BG;
      ctx.fillRect(pad, pad, width, size + pad);
      ctx.fillStyle = LABEL_TEXT;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, pad * 2, pad + (size + pad) / 2);
    }

    /** @returns {Promise<Blob>} */
    function toBlob() {
      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('無法產生截圖'))), 'image/png');
      });
    }

    return Object.freeze({ prepare, drawFrame, drawBox, drawBanner, toBlob });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createStage });
})(self);
