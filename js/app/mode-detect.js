/**
 * 物件偵測模式：使用 D-FINE（DETR 系列）找出畫面中的物件並框起來（Objects365 版認得 365 類，COCO 版 80 類）。
 *
 * 攝影機播放中另外做三件事，讓框看起來是即時的：
 *  - 輸入大小依這台裝置的速度自動調整（js/core/pacing.js）；圖片與暫停的畫面用模型原本的 640，最準。
 *  - 兩次辨識之間，框跟著畫面上的物體移動，並補上辨識花掉的時間（box-tracker.js）。
 *  - 框淡入淡出、平滑移動，模型偶爾漏掉一次也不會閃。
 */
(function (root) {
  'use strict';

  const { detection, labels, pacing } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  /** 模型端先用較低門檻取回結果，畫面上再依滑桿篩選，調整滑桿時不必重新辨識。 */
  const MODEL_MIN_SCORE = 0.1;
  const MIN_BOXES = 1;
  const MAX_BOXES = 100;
  const DEFAULT_BOXES = 30;

  function createDetectMode() {
    const thresholdInput = ui.$('#detect-threshold');
    const thresholdValue = ui.$('#detect-threshold-value');
    const maxInput = ui.$('#detect-max');
    const summaryNode = ui.$('#detect-summary');
    const listNode = ui.$('#detect-list');
    const classesNode = ui.$('#detect-classes');
    const picker = root.VisionApp.createModelPicker('detect', { select: ui.$('#detect-model'), spec: ui.$('#detect-spec') }, models.knownDevice);
    const tracker = root.VisionApp.createBoxTracker();
    let onSettingsChange = () => {};
    /** 攝影機用的輸入大小（依速度調整）；換模型後重新開始。 */
    let pacer = null;
    /** 最近一次攝影機辨識花的時間與輸入大小，給畫面上的即時讀數用。 */
    let stats = null;
    /** 已經交給 tracker 的那一次結果：同一次結果只交一次。 */
    let tracked = null;
    /** 每換一次模型加一：辨識到一半換了模型時，用它認出「這是舊模型的結果」。 */
    let generation = 0;

    function resetTracking() {
      tracker.reset();
      tracked = null;
    }

    /** 標題旁的類別數，以及這個模型預設的信心門檻（每個模型給分的習慣不同，見 catalog 的 threshold）。 */
    function showModel() {
      const spec = picker.current();
      classesNode.textContent = `${spec.classes} 類 · 中文名稱`;
      thresholdInput.value = String(Math.round(spec.threshold * 100));
      thresholdValue.textContent = `${thresholdInput.value}%`;
    }

    /** 空白或非數字時回到預設值，其餘限制在允許範圍內。 */
    function maxBoxes() {
      const raw = maxInput.value.trim();
      const value = raw === '' ? Number.NaN : Math.round(Number(raw));
      return Number.isFinite(value) ? Math.min(MAX_BOXES, Math.max(MIN_BOXES, value)) : DEFAULT_BOXES;
    }

    function threshold() {
      return Number(thresholdInput.value) / 100;
    }

    function visible(result) {
      return detection.filterDetections(result.raw, threshold());
    }

    /** @param {CanvasImageSource} source @returns {number} 影像的寬 ÷ 高；還不知道就當成正方形 */
    function aspectOf(source) {
      const width = source.videoWidth || source.naturalWidth || source.width;
      const height = source.videoHeight || source.naturalHeight || source.height;
      return width > 0 && height > 0 ? width / height : 1;
    }

    /** 攝影機這一次要用的輸入等級；第一次時依實際使用的裝置（顯示卡或 CPU）決定起點。 */
    async function liveSide() {
      if (!pacer) {
        const mine = generation;
        const spec = picker.current();
        const device = (await models.deviceOf(spec.key)) || models.knownDevice(spec);
        const start = pacing.createPacer(pacing.initialSide({ constrained: models.deviceProfile.constrained, device }));
        // 等待期間換了模型：這是舊模型的裝置，不拿來當新模型的起點（這次的結果 main.js 也會丟掉）
        if (mine !== generation) {
          return start.side;
        }
        pacer = pacer || start;
      }
      return pacer.side;
    }

    /**
     * 這一格要畫的框。
     *  - 攝影機即時辨識的結果：框跟著物體移動（tracker）。暫停時不再移動，停在最後的位置——那正是停住的這一格。
     *  - 圖片、或暫停後用完整大小辨識的結果：直接畫在結果的位置。攝影機又開始播放後它就過時了，不畫，等下一次即時結果。
     * @returns {{ class: string, score: number, bbox: number[], alpha: number }[]}
     */
    function boxesToDraw(result, { live, now, source, size }) {
      if (!result.live) {
        resetTracking();
        return live ? [] : visible(result).map((d) => ({ ...d, alpha: 1 }));
      }
      if (result !== tracked) {
        tracker.accept(result.raw, now);
        tracked = result;
      }
      if (live && source && size) {
        tracker.step(source, size);
      }
      const minScore = threshold();
      return tracker.boxes(now).filter((d) => d.score >= minScore);
    }

    thresholdInput.addEventListener('input', () => {
      thresholdValue.textContent = `${thresholdInput.value}%`;
      onSettingsChange({ rerun: false, reload: false });
    });
    maxInput.addEventListener('change', () => {
      maxInput.value = String(maxBoxes());
      onSettingsChange({ rerun: true, reload: false });
    });
    picker.onChange(() => {
      generation += 1;
      pacer = null;
      stats = null;
      resetTracking();
      showModel();
      onSettingsChange({ rerun: true, reload: true });
    });
    showModel();

    function renderCounts(counts) {
      const items = counts.map((c) =>
        ui.el('li', { className: 'count-item' }, [
          ui.el('span', { className: 'swatch', style: { '--swatch': detection.colorForLabel(c.label) } }),
          ui.el('span', { className: 'count-name', text: c.name }),
          ui.el('span', { className: 'count-en', text: c.label }),
          ui.el('span', { className: 'count-num', text: `×${c.count}` }),
        ]),
      );
      listNode.replaceChildren(...items);
    }

    function headline(result) {
      const count = visible(result).length;
      return count ? `共偵測到 ${count} 個物件` : detection.EMPTY_SUMMARY;
    }

    return Object.freeze({
      id: 'detect',
      title: '物件偵測',
      picker,
      loadingText: '正在載入物件偵測模型…',
      ensureReady: () => models.load(picker.key()),
      /**
       * @param {CanvasImageSource} source
       * @param {{ live?: boolean }} [frame] live：播放中的攝影機（輸入大小依速度調整、長寬比照畫面）；
       *   圖片與暫停的畫面用模型原本的 640×640
       */
      async infer(source, { live = false } = {}) {
        const mine = generation;
        // 模型訓練時的輸入邊長（catalog 的 fullSide，沒寫就是 D-FINE 的 640）：圖片用它，攝影機不超過它
        const full = picker.current().fullSide || pacing.FULL_SIDE;
        const size = live
          ? pacing.inputSize(Math.min(await liveSide(), full), aspectOf(source))
          : Object.freeze({ width: full, height: full });
        if (live) {
          tracker.markCapture();
        }
        const startedAt = performance.now();
        const found = await models.detect(picker.key(), source, { maxBoxes: maxBoxes(), minScore: MODEL_MIN_SCORE, size });
        // 同一個物體被兩個相近的類別各框一次時（汽車／跑車），只留分數高的
        const raw = detection.suppressDuplicates(found);
        // 辨識到一半換了模型：這次的耗時是舊模型的，不拿來調整新模型的輸入大小
        if (live && mine === generation) {
          const ms = performance.now() - startedAt;
          pacer = pacer ? pacing.step(pacer, ms) : pacer;
          // tooSlow：輸入已經縮到最小還是跟不上，畫面上建議換較輕的模型
          stats = Object.freeze({ ms, width: size.width, height: size.height, tooSlow: pacing.isTooSlow(pacer) });
        }
        return Object.freeze({ raw, live });
      },
      /**
       * @param {object} stage
       * @param {{ raw: object[], live: boolean }} result
       * @param {{ live?: boolean, now?: number, source?: HTMLVideoElement, size?: { width: number, height: number } }} [frame]
       *   main.js 每一格重畫時傳入：是不是播放中的攝影機、現在的時間、攝影機畫面與它的寬高
       */
      draw(stage, result, { live = false, now = 0, source = null, size = null } = {}) {
        boxesToDraw(result, { live, now, source, size }).forEach((d) => {
          const text = `${labels.toChinese(d.class)} ${detection.formatPercent(d.score)}`;
          stage.drawBox(d.bbox, text, detection.colorForLabel(d.class), d.alpha);
        });
      },
      render(result) {
        summaryNode.textContent = headline(result);
        renderCounts(detection.countByClass(visible(result)));
      },
      summarize(result) {
        return detection.summarizeCounts(detection.countByClass(visible(result)));
      },
      /** 全螢幕掃描畫面下方的摘要：一句話，加上每一類的數量。 */
      liveSummary(result) {
        const chips = detection.countByClass(visible(result)).map((c) => ({ text: `${c.name} ×${c.count}`, color: detection.colorForLabel(c.label) }));
        return { text: headline(result), chips };
      },
      /**
       * @returns {{ ms: number, width: number, height: number, tooSlow: boolean } | null}
       *   最近一次攝影機辨識花的時間（毫秒）、輸入的寬高，以及是不是該建議換較輕的模型
       */
      liveStats() {
        return stats;
      },
      reset() {
        summaryNode.textContent = '等待影像…';
        listNode.replaceChildren();
        stats = null;
        resetTracking();
      },
      /** @param {(change: { rerun: boolean, reload: boolean }) => void} listener */
      setSettingsListener(listener) {
        onSettingsChange = listener;
      },
      deactivate() {
        resetTracking();
      },
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createDetectMode });
})(self);
