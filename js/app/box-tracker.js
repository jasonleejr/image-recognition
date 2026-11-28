/**
 * 攝影機畫面上的框追蹤（物件偵測用）：每一格把畫面縮成很小的灰階圖，量每個框從「交給模型的那一格」到現在
 * 移動了多少，讓框一直黏在物體上；辨識結果回來時再補上這段移動（js/core/tracks.js）。
 *
 * 為什麼和「交給模型的那一格」比，而不是和上一格比：每格只移動零點幾個像素時，逐格相加會越差越多、
 * 慢慢飄走；固定和同一格比，誤差不會累積，而且量到的正好就是結果回來時要補的移動量。
 *
 * 量法分兩步：先量整張畫面（鏡頭本身的移動，找的範圍大），再在它附近量每個框（範圍小、很快）；
 * 量不準的框（沒有紋理、被擋住）就跟著整張畫面走。160 點寬的灰階圖上，一格的計算不到 1 毫秒。
 */
(function (root) {
  'use strict';

  const { motion, tracks } = root.VisionCore;

  /** 灰階縮圖的長邊（像素）。 */
  const GRAY_SIDE = 160;
  /** 整張畫面：每一格最多比上一格多找幾個像素（縮圖上）。8 ÷ 160 = 每格 5% 的畫面，用力甩鏡頭才會超過。 */
  const WHOLE_RANGE = 8;
  const WHOLE_GRID = 12;
  /** 每個框：在預估位置附近找幾個像素。 */
  const BOX_RANGE = 3;
  /** 信心低於這個值就不採用這次量到的移動。 */
  const MIN_CONFIDENCE = 0.45;
  /** 最多個別量幾個框（分數高的優先），其餘跟著整張畫面走，確保每一格的計算量有上限。 */
  const MAX_MEASURED = 40;

  function createBoxTracker() {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let state = tracks.createState();
    /** @type {{ gray: Uint8Array, width: number, height: number, scale: number } | null} 最近一格 */
    let current = null;
    /** 交給模型的那一格。 */
    let reference = null;
    /** 整張畫面從 reference 到現在移動了多少（縮圖像素）。 */
    let wholeSince = [0, 0];

    function grab(video, size) {
      const scale = GRAY_SIDE / Math.max(size.width, size.height);
      const width = Math.max(1, Math.round(size.width * scale));
      const height = Math.max(1, Math.round(size.height * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.drawImage(video, 0, 0, width, height);
      return { gray: motion.toGray(context.getImageData(0, 0, width, height).data, width, height), width, height, scale };
    }

    /** 這一格和 reference 比，更新每個框的位置。 */
    function follow(frame) {
      const { width, height, scale } = frame;
      const whole = motion.estimateShift(reference.gray, frame.gray, width, height, motion.centralBox(width, height), {
        range: WHOLE_RANGE,
        grid: WHOLE_GRID,
        origin: wholeSince,
      });
      const nextWhole = whole.confidence >= MIN_CONFIDENCE ? [whole.dx, whole.dy] : wholeSince;
      const wholeStep = [nextWhole[0] - wholeSince[0], nextWhole[1] - wholeSince[1]];
      let budget = MAX_MEASURED;
      state = tracks.shift(
        state,
        (track) => {
          if (budget <= 0) {
            return null;
          }
          budget -= 1;
          const [x, y, w, h] = track.bbox;
          const [sx, sy] = track.since;
          // 這個框在 reference 那一格的位置（縮圖座標），以及預估它現在移動了多少：上一格量到的，加上這一格鏡頭的移動
          const box = [(x - sx) * scale, (y - sy) * scale, w * scale, h * scale];
          const origin = [sx * scale + wholeStep[0], sy * scale + wholeStep[1]];
          const own = motion.estimateShift(reference.gray, frame.gray, width, height, box, { range: BOX_RANGE, origin });
          return own.confidence >= MIN_CONFIDENCE ? [own.dx / scale - sx, own.dy / scale - sy] : null;
        },
        [wholeStep[0] / scale, wholeStep[1] / scale],
      );
      wholeSince = nextWhole;
    }

    return Object.freeze({
      /**
       * 攝影機每有新的一格就呼叫一次（main.js 只在有新畫面時重畫）：擷取畫面並讓框跟著移動。
       * @param {HTMLVideoElement} video
       * @param {{ width: number, height: number }} size 影像原本的寬高
       */
      step(video, size) {
        if (!(size.width > 0) || !(size.height > 0)) {
          return;
        }
        const frame = grab(video, size);
        const comparable = reference !== null && reference.width === frame.width && reference.height === frame.height;
        current = frame;
        if (comparable) {
          follow(frame);
        }
      },
      /** 把畫面交給模型的那一刻呼叫：之後的移動都和這一格比。 */
      markCapture() {
        reference = current;
        wholeSince = [0, 0];
        state = tracks.markCapture(state);
      },
      /** @param {{ class: string, score: number, bbox: number[] }[]} detections 辨識結果回來了 @param {number} now */
      accept(detections, now) {
        state = tracks.reconcile(state, detections, now);
      },
      /** @param {number} now @returns 這一格要畫的框（含透明度） */
      boxes(now) {
        return tracks.displayed(state, now);
      },
      reset() {
        state = tracks.createState();
        current = null;
        reference = null;
        wholeSince = [0, 0];
      },
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createBoxTracker });
})(self);
