/**
 * 物件偵測模式：使用 D-FINE（DETR 系列）找出畫面中的 COCO 80 類物件並框起來。
 */
(function (root) {
  'use strict';

  const { detection, labels } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  /** 模型端先用較低門檻取回結果，畫面上再依滑桿篩選，調整滑桿時不必重新辨識。 */
  const MODEL_MIN_SCORE = 0.1;
  const MIN_BOXES = 1;
  const MAX_BOXES = 100;
  const DEFAULT_BOXES = 30;
  /** 攝影機畫面上，框從舊位置滑到新位置花多久（毫秒）：夠順，又不會讓框明顯落後。 */
  const GLIDE_MS = 150;

  function createDetectMode() {
    const thresholdInput = ui.$('#detect-threshold');
    const thresholdValue = ui.$('#detect-threshold-value');
    const maxInput = ui.$('#detect-max');
    const summaryNode = ui.$('#detect-summary');
    const listNode = ui.$('#detect-list');
    const picker = root.VisionApp.createModelPicker('detect', { select: ui.$('#detect-model'), spec: ui.$('#detect-spec') }, models.knownDevice);
    let onSettingsChange = () => {};
    /** 平滑移動的狀態：哪一次結果開始滑、從哪些框滑過去、什麼時候開始；shown 是上一格畫出來的框。 */
    let glide = { result: null, from: [], start: 0 };
    let shown = [];

    function resetGlide() {
      glide = { result: null, from: [], start: 0 };
      shown = [];
    }

    /**
     * 攝影機播放中：新結果一來，框從目前畫面上的位置滑過去（detection.glideDetections）；
     * 圖片或暫停時直接畫在結果的位置（不會再有下一格把框滑完）。
     */
    function boxesToDraw(result, { live, now }) {
      const target = visible(result);
      if (!live) {
        resetGlide();
        return target;
      }
      if (result !== glide.result) {
        glide = { result, from: shown, start: now };
      }
      shown = detection.glideDetections(glide.from, target, (now - glide.start) / GLIDE_MS);
      return shown;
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

    thresholdInput.addEventListener('input', () => {
      thresholdValue.textContent = `${thresholdInput.value}%`;
      onSettingsChange({ rerun: false, reload: false });
    });
    maxInput.addEventListener('change', () => {
      maxInput.value = String(maxBoxes());
      onSettingsChange({ rerun: true, reload: false });
    });
    picker.onChange(() => onSettingsChange({ rerun: true, reload: true }));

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

    return Object.freeze({
      id: 'detect',
      title: '物件偵測',
      picker,
      loadingText: '正在載入物件偵測模型…',
      ensureReady: () => models.load(picker.key()),
      async infer(source) {
        const raw = await models.detect(picker.key(), source, { maxBoxes: maxBoxes(), minScore: MODEL_MIN_SCORE });
        return { raw };
      },
      /** @param {{ live?: boolean, now?: number }} [frame] main.js 每一格重畫時傳入：是不是播放中的攝影機、現在的時間 */
      draw(stage, result, { live = false, now = 0 } = {}) {
        boxesToDraw(result, { live, now }).forEach((d) => {
          const text = `${labels.toChinese(d.class)} ${detection.formatPercent(d.score)}`;
          stage.drawBox(d.bbox, text, detection.colorForLabel(d.class));
        });
      },
      render(result) {
        const shown = visible(result);
        summaryNode.textContent = shown.length ? `共偵測到 ${shown.length} 個物件` : detection.EMPTY_SUMMARY;
        renderCounts(detection.countByClass(shown));
      },
      summarize(result) {
        return detection.summarizeCounts(detection.countByClass(visible(result)));
      },
      reset() {
        summaryNode.textContent = '等待影像…';
        listNode.replaceChildren();
        resetGlide();
      },
      /** @param {(change: { rerun: boolean, reload: boolean }) => void} listener */
      setSettingsListener(listener) {
        onSettingsChange = listener;
      },
      deactivate() {
        resetGlide();
      },
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createDetectMode });
})(self);
