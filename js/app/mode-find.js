/**
 * 用文字找物件（開放詞彙偵測）：使用 OWLv2，輸入想找的東西就框出來，不限 COCO 80 類。
 * OWLv2 只懂英文，所以每一行寫成「中文名稱=english」，畫面顯示中文、模型看英文。
 */
(function (root) {
  'use strict';

  const { detection, prompts } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  const MODEL_MIN_SCORE = 0.05;
  const DEFAULT_TARGETS = ['杯子=cup', '手機=mobile phone', '眼鏡=glasses', '鑰匙=keys', '原子筆=pen'].join('\n');

  function createFindMode() {
    const targetsInput = ui.$('#find-targets');
    const applyButton = ui.$('#find-apply');
    const thresholdInput = ui.$('#find-threshold');
    const thresholdValue = ui.$('#find-threshold-value');
    const messageNode = ui.$('#find-message');
    const listNode = ui.$('#find-list');
    const picker = root.VisionApp.createModelPicker('find', { select: ui.$('#find-model'), spec: ui.$('#find-spec') }, models.knownDevice);
    let onSettingsChange = () => {};
    let targets = [];

    function applyTargets() {
      const parsed = prompts.parseLabels(targetsInput.value);
      const missing = prompts.missingEnglish(parsed.labels);
      targets = parsed.labels.filter((l) => l.hasEnglish);
      const notes = [...parsed.errors];
      if (missing.length) {
        notes.push(`「${missing.join('、')}」沒有附英文，已略過（例：杯子=cup）`);
      }
      messageNode.textContent = notes.length ? notes.join('；') : `正在尋找 ${targets.length} 種物件`;
      messageNode.dataset.tone = notes.length ? 'warn' : 'ok';
    }

    function visible(result) {
      return detection.filterDetections(result.raw, Number(thresholdInput.value) / 100);
    }

    targetsInput.value = DEFAULT_TARGETS;
    applyTargets();

    applyButton.addEventListener('click', () => {
      applyTargets();
      onSettingsChange({ rerun: true, reload: false });
    });
    thresholdInput.addEventListener('input', () => {
      thresholdValue.textContent = `${thresholdInput.value}%`;
      onSettingsChange({ rerun: false, reload: false });
    });
    picker.onChange(() => onSettingsChange({ rerun: true, reload: true }));

    return Object.freeze({
      id: 'find',
      title: '用文字找物件',
      picker,
      loadingText: '正在載入開放詞彙偵測模型…',
      ensureReady: () => models.load(picker.key()),
      async infer(source) {
        if (!targets.length) {
          return { raw: [] };
        }
        return { raw: await models.findObjects(picker.key(), source, targets, MODEL_MIN_SCORE) };
      },
      draw(stage, result) {
        visible(result).forEach((d) => {
          stage.drawBox(d.bbox, `${d.class} ${detection.formatPercent(d.score)}`, detection.colorForLabel(d.class));
        });
      },
      render(result) {
        const counts = detection.countByClass(visible(result));
        if (!counts.length) {
          ui.emptyState(listNode, targets.length ? '沒有找到符合的物件，可以試著降低門檻' : '請先輸入要找的物件');
          return;
        }
        listNode.replaceChildren(
          ...counts.map((c) =>
            ui.el('li', { className: 'count-item' }, [
              ui.el('span', { className: 'swatch', style: { '--swatch': detection.colorForLabel(c.label) } }),
              ui.el('span', { className: 'count-name', text: c.name }),
              ui.el('span', { className: 'count-num', text: `×${c.count}` }),
            ]),
          ),
        );
      },
      summarize(result) {
        return detection.summarizeCounts(detection.countByClass(visible(result)));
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

  root.VisionApp = Object.assign({}, root.VisionApp, { createFindMode });
})(self);
