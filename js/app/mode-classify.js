/**
 * 影像分類模式：判斷整張畫面最像 ImageNet 1000 類中的哪一類。
 * 預設 EVA-02-L/14（448×448，ImageNet Top-1 90.0%），也可改用較輕的 ConvNeXt V2-L。
 */
(function (root) {
  'use strict';

  const { detection, labels } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  const TOP_K = 5;
  const SUMMARY_COUNT = 3;

  function createClassifyMode() {
    const listNode = ui.$('#classify-list');
    const picker = root.VisionApp.createModelPicker('classify', { select: ui.$('#classify-model'), spec: ui.$('#classify-spec') }, models.knownDevice);
    let onSettingsChange = () => {};
    picker.onChange(() => onSettingsChange({ rerun: true, reload: true }));

    return Object.freeze({
      id: 'classify',
      title: '影像分類',
      picker,
      loadingText: '正在載入影像分類模型…',
      ensureReady: () => models.load(picker.key()),
      async infer(source) {
        const predictions = await models.classify(picker.key(), source, TOP_K);
        return {
          predictions: predictions.map((p) => ({
            name: labels.primaryImageNetName(p.className),
            probability: p.probability,
          })),
        };
      },
      draw(stage, result) {
        const top = result.predictions[0];
        if (top) {
          stage.drawBanner(top.name, detection.formatPercent(top.probability));
        }
      },
      render(result) {
        if (!result.predictions.length) {
          ui.emptyState(listNode, '沒有辨識結果');
          return;
        }
        ui.renderBars(
          listNode,
          result.predictions.map((p, index) => ({ label: p.name, value: p.probability, highlight: index === 0 })),
        );
      },
      summarize(result) {
        const top = result.predictions.slice(0, SUMMARY_COUNT);
        return top.length ? top.map((p) => `${p.name} ${detection.formatPercent(p.probability)}`).join('、') : '沒有辨識結果';
      },
      reset() {
        ui.emptyState(listNode, '等待影像…');
      },
      setSettingsListener(listener) {
        onSettingsChange = listener;
      },
      deactivate() {},
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createClassifyMode });
})(self);
