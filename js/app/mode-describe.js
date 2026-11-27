/**
 * 自訂文字分類（零樣本分類）：使用 SigLIP 2，自己寫候選類別，不必收集任何樣本。
 * SigLIP 對每個類別各自給出「符合程度」（sigmoid），所以分數加起來不一定是 100%。
 */
(function (root) {
  'use strict';

  const { detection, prompts } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  const DEFAULT_LABELS = ['貓=cat', '狗=dog', '人=person', '珍珠奶茶=bubble tea', '機車=scooter', '筆記型電腦=laptop', '便當=bento box'].join('\n');

  function createDescribeMode() {
    const labelsInput = ui.$('#describe-labels');
    const applyButton = ui.$('#describe-apply');
    const messageNode = ui.$('#describe-message');
    const listNode = ui.$('#describe-list');
    const picker = root.VisionApp.createModelPicker('describe', { select: ui.$('#describe-model'), spec: ui.$('#describe-spec') }, models.knownDevice);
    let onSettingsChange = () => {};
    let targets = [];

    function applyLabels() {
      const parsed = prompts.parseLabels(labelsInput.value);
      targets = parsed.labels;
      const notes = [...parsed.errors];
      if (targets.length < 2) {
        notes.push('至少需要 2 個類別');
      }
      const missing = prompts.missingEnglish(targets);
      if (missing.length) {
        notes.push(`「${missing.join('、')}」只用中文，可以用，但附上英文通常更準`);
      }
      messageNode.textContent = notes.length ? notes.join('；') : `共 ${targets.length} 個類別`;
      messageNode.dataset.tone = notes.length ? 'warn' : 'ok';
    }

    labelsInput.value = DEFAULT_LABELS;
    applyLabels();
    applyButton.addEventListener('click', () => {
      applyLabels();
      onSettingsChange({ rerun: true, reload: false });
    });
    picker.onChange(() => onSettingsChange({ rerun: true, reload: true }));

    return Object.freeze({
      id: 'describe',
      title: '自訂文字分類',
      picker,
      loadingText: '正在載入 SigLIP 2…',
      ensureReady: () => models.load(picker.key()),
      async infer(source) {
        if (targets.length < 2) {
          return { predictions: [] };
        }
        return { predictions: await models.describe(picker.key(), source, targets) };
      },
      draw(stage, result) {
        const top = result.predictions[0];
        if (top) {
          stage.drawBanner(top.name, detection.formatPercent(top.probability));
        }
      },
      render(result) {
        if (!result.predictions.length) {
          ui.emptyState(listNode, '請輸入至少 2 個類別後按「套用」');
          return;
        }
        ui.renderBars(
          listNode,
          result.predictions.map((p, index) => ({
            label: p.name,
            value: p.probability,
            color: detection.colorForLabel(p.name),
            highlight: index === 0,
          })),
        );
      },
      summarize(result) {
        const top = result.predictions[0];
        return top ? `${top.name} ${detection.formatPercent(top.probability)}` : '沒有辨識結果';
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

  root.VisionApp = Object.assign({}, root.VisionApp, { createDescribeMode });
})(self);
