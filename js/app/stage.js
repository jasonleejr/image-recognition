/**
 * 畫布繪製：把影像畫到畫布上，並疊加偵測框與辨識結果標籤。
 */
(function (root) {
  'use strict';

  const { geometry, detection } = root.VisionCore;

  const MAX_STAGE_SIDE = 1280;
  const CONSTRAINED_STAGE_SIDE = 960;
  const MIN_FONT_PX = 14;
  /** 字的大小 = 畫布短邊 ÷ 這個數：橫的 1280×720 是 24，手機直的 540×960 是 18（鋪滿螢幕後約 16 點）。 */
  const FONT_DIVISOR = 30;
  const FONT_FAMILY = 'system-ui, "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  const BANNER_BG = 'rgba(15, 23, 42, 0.72)';
  const LABEL_TEXT = '#ffffff';
  /** 框的標籤底色：接近黑色的半透明，壓在任何畫面上字都看得清楚。 */
  const TAG_BG = 'rgba(8, 8, 10, 0.78)';
  /** 框裡淡淡的一層顏色、整圈細線的不透明度；四個角的粗線是 1。 */
  const BOX_TINT = 0.08;
  const BOX_OUTLINE = 0.5;
  /** 影像完整顯示、沒有任何部分在螢幕外。 */
  const WHOLE_FRAME = Object.freeze({ cropX: 0, cropY: 0, padTop: 0, banner: true });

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
    let view = { width: 0, height: 0, scale: 1, mirrored: false, insetX: 0, insetTop: 0, banner: true };

    /**
     * 依影像尺寸調整畫布大小。
     * @param {{ width: number, height: number }} sourceSize
     * @param {boolean} mirrored
     * @param {{ cropX: number, cropY: number, padTop: number, banner: boolean }} [frame] 全螢幕掃描畫面把影像放大填滿螢幕時，
     *   左右、上下各有多少比例在螢幕外、最上面有多少被讀數列蓋住（標籤要避開）；banner：要不要畫大字橫幅（見 live-view.js 的 frame()）
     */
    function prepare(sourceSize, mirrored, frame = WHOLE_FRAME) {
      const fit = geometry.fitWithin(sourceSize.width, sourceSize.height, maxSide);
      if (canvas.width !== fit.width || canvas.height !== fit.height) {
        canvas.width = fit.width;
        canvas.height = fit.height;
      }
      view = { ...fit, mirrored, insetX: fit.width * frame.cropX, insetTop: fit.height * (frame.cropY + frame.padTop), banner: frame.banner };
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
      return Math.max(MIN_FONT_PX, Math.round(Math.min(view.width, view.height) / FONT_DIVISOR));
    }

    /** 圓角矩形的路徑（舊瀏覽器沒有 roundRect 時用 arcTo 畫）。 */
    function roundedPath(x, y, w, h, radius) {
      const r = Math.max(0, Math.min(radius, w / 2, h / 2));
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, r);
        return;
      }
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    /** 四個角各一段轉彎的線（取景框的樣子）；arm 是每一邊的長度。 */
    function cornerPath(x, y, w, h, radius, arm) {
      const a = Math.max(arm, radius);
      ctx.beginPath();
      ctx.moveTo(x, y + a);
      ctx.arcTo(x, y, x + a, y, radius);
      ctx.lineTo(x + a, y);
      ctx.moveTo(x + w - a, y);
      ctx.arcTo(x + w, y, x + w, y + a, radius);
      ctx.lineTo(x + w, y + a);
      ctx.moveTo(x + w, y + h - a);
      ctx.arcTo(x + w, y + h, x + w - a, y + h, radius);
      ctx.lineTo(x + w - a, y + h);
      ctx.moveTo(x + a, y + h);
      ctx.arcTo(x, y + h, x, y + h - a, radius);
      ctx.lineTo(x, y + h - a);
    }

    /** 框左上方的標籤：深色膠囊，一個類別顏色的圓點，白字。上面放不下時放進框裡。 */
    function drawTag(x, y, text, color, size) {
      const padX = size * 0.55;
      const dot = size * 0.44;
      const gap = size * 0.36;
      const tagHeight = size * 1.6;
      ctx.font = `600 ${size}px ${FONT_FAMILY}`;
      const tagWidth = padX * 2 + dot + gap + ctx.measureText(text).width;
      // 標籤留在看得到的範圍裡（影像被放大裁邊時兩側在螢幕外；最上面一段在螢幕外或被讀數列蓋住）
      const above = y - tagHeight - gap;
      const fitsAbove = above >= view.insetTop;
      const tagY = fitsAbove ? above : Math.max(y, view.insetTop) + gap;
      const tagX = Math.max(view.insetX, Math.min(fitsAbove ? x : x + gap, view.width - view.insetX - tagWidth));
      roundedPath(tagX, tagY, tagWidth, tagHeight, tagHeight / 2);
      ctx.fillStyle = TAG_BG;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(tagX + padX + dot / 2, tagY + tagHeight / 2, dot / 2, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.fillStyle = LABEL_TEXT;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, tagX + padX + dot + gap, tagY + tagHeight / 2 + size * 0.04);
    }

    function toStageBox(bbox) {
      const scaled = geometry.scaleBox(bbox, view.scale);
      return view.mirrored ? detection.mirrorBox(scaled, view.width) : scaled;
    }

    /**
     * 畫一個框：淡淡的色塊、一圈細線、四個角的粗線，加上標籤。
     * @param {number[]} bbox 原始影像座標 [x, y, w, h]
     * @param {string} text
     * @param {string} color
     * @param {number} [alpha] 0～1 的不透明度（攝影機畫面上的框淡入淡出時用）
     */
    function drawBox(bbox, text, color, alpha = 1) {
      const opacity = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
      if (opacity === 0) {
        return;
      }
      const [x, y, w, h] = toStageBox(bbox);
      const size = fontSize();
      const line = Math.max(2, size / 7);
      const radius = Math.min(size * 0.55, w / 4, h / 4);
      const arm = Math.min(size * 1.2, w * 0.28, h * 0.28);
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      roundedPath(x, y, w, h, radius);
      ctx.globalAlpha = opacity * BOX_TINT;
      ctx.fill();
      ctx.globalAlpha = opacity * BOX_OUTLINE;
      ctx.lineWidth = line * 0.6;
      ctx.stroke();
      cornerPath(x, y, w, h, radius, arm);
      ctx.globalAlpha = opacity;
      ctx.lineWidth = line * 1.4;
      ctx.stroke();
      drawTag(x, y, text, color, size);
      ctx.restore();
    }

    /**
     * 在左上角顯示大字的辨識結果。
     * @param {string} title
     * @param {string} detail
     */
    function drawBanner(title, detail) {
      if (!view.banner) {
        return;
      }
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
