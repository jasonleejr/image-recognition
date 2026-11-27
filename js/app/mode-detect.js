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

  function createDetectMode() {
    const thresholdInput = ui.$('#detect-threshold');
    const thresholdValue = ui.$('#detect-threshold-value');
    const maxInput = ui.$('#detect-max');
    const summaryNode = ui.$('#detect-summary');
    const listNode = ui.$('#detect-list');
    const picker = root.VisionApp.createModelPicker('detect', { select: ui.$('#detect-model'), spec: ui.$('#detect-spec') }, models.knownDevice);
    let onSettingsChange = () => {};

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
      draw(stage, result) {
        visible(result).forEach((d) => {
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
      },
      /** @param {(change: { rerun: boolean, reload: boolean }) => void} listener */
      setSettingsListener(listener) {
        onSettingsChange = listener;
      },
      deactivate() {},
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createDetectMode });
})(self);
