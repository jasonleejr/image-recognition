/**
 * 自訂辨識模式：使用者自己建立類別並收集樣本，系統以 DINOv3 特徵 + KNN 即時辨識。
 * 例如建立「剪刀」「石頭」「布」三個類別，各收集幾十張手勢照片，就能做出猜拳辨識器。
 */
(function (root) {
  'use strict';

  const { knn, detection, media, history, catalog } = root.VisionCore;
  const { ui, models } = root.VisionApp;

  const DEFAULT_K = 5;
  const MAX_MODEL_BYTES = 64 * 1024 * 1024;
  const PRIMARY_BUTTON = 0;

  /**
   * @param {{ getSource: () => { kind: string, element: CanvasImageSource | null }, requestRerun: () => void }} context
   */
  function createCustomMode(context) {
    const form = ui.$('#custom-form');
    const nameInput = ui.$('#custom-name');
    const classList = ui.$('#custom-classes');
    const kInput = ui.$('#custom-k');
    const kValue = ui.$('#custom-k-value');
    const resultNode = ui.$('#custom-result');
    const hintNode = ui.$('#custom-hint');
    const exportButton = ui.$('#custom-export');
    const importInput = ui.$('#custom-import');

    const picker = root.VisionApp.createModelPicker('custom', { select: ui.$('#custom-model'), spec: ui.$('#custom-spec') }, models.knownDevice);
    let onSettingsChange = () => {};
    let model = knn.createModel(picker.key());
    let collectingId = null;
    let holdCollected = 0;
    /** 這次按住期間是否已經處理過（收集到樣本或已提示上限），放開時的 click 就不必再加一張。 */
    let holdHandled = false;
    /**
     * 類別被刪除或整個模型被匯入取代時加一。
     * 擷取特徵需要等待，等完若發現編號變了，代表原本的類別可能已不存在，這張樣本就放棄。
     */
    let epoch = 0;
    let rows = new Map();

    function currentK() {
      const value = Number(kInput.value);
      return Number.isInteger(value) && value > 0 ? value : DEFAULT_K;
    }

    function updateHint() {
      const withSamples = model.classes.filter((c) => c.samples.length > 0).length;
      if (model.classes.length === 0) {
        hintNode.textContent = '第 1 步：輸入類別名稱（例如「剪刀」「石頭」「布」），按「新增」。';
      } else if (withSamples < 2) {
        hintNode.textContent = '第 2 步：對著攝影機「按住收集」，或「加入圖片」。建議至少兩個類別、每類 20 張以上。';
      } else {
        hintNode.textContent = '第 3 步：完成！把物品放到鏡頭前，下方會即時顯示辨識結果。';
      }
    }

    function updateCounts() {
      model.classes.forEach((c) => {
        const entry = rows.get(c.id);
        if (entry) {
          entry.count.textContent = `${c.samples.length} / ${knn.MAX_SAMPLES_PER_CLASS} 張`;
          entry.row.classList.toggle('is-collecting', collectingId === c.id);
        }
      });
      exportButton.disabled = knn.totalSamples(model) === 0;
    }

    function setModel(next, structural = false) {
      model = next;
      picker.setLocked(knn.totalSamples(model) > 0, '已經收集了樣本；要換特徵模型請先清空所有樣本');
      if (structural) {
        renderClasses();
      } else {
        updateCounts();
      }
      updateHint();
    }

    function stopCollect() {
      if (collectingId === null) {
        return;
      }
      collectingId = null;
      updateCounts();
      if (holdCollected > 0) {
        ui.toast(`已收集 ${holdCollected} 張樣本`, 'success');
      }
    }

    function startCollect(classId, event) {
      if (event.button !== PRIMARY_BUTTON) {
        return;
      }
      holdCollected = 0;
      holdHandled = false;
      if (context.getSource().kind === 'camera') {
        collectingId = classId;
        updateCounts();
      }
    }

    async function addCurrentFrame(classId) {
      const source = context.getSource();
      if (!source.element) {
        ui.toast('請先開啟攝影機或上傳圖片', 'warn');
        return;
      }
      const startedAt = epoch;
      try {
        if (knn.isClassFull(model, classId)) {
          ui.toast('這個類別的樣本已達上限', 'warn');
          return;
        }
        const embedding = await models.embed(model.extractor, source.element);
        if (startedAt !== epoch) {
          return;
        }
        setModel(knn.addSample(model, classId, embedding));
        context.requestRerun();
      } catch (error) {
        ui.toast(ui.errorMessage(error), 'error');
      }
    }

    async function addFromFiles(classId, files) {
      const startedAt = epoch;
      let added = 0;
      const problems = [];
      for (const file of files) {
        const check = media.validateImageFile(file);
        if (!check.ok) {
          problems.push(check.message);
          continue;
        }
        try {
          if (knn.isClassFull(model, classId)) {
            problems.push('樣本已達上限，其餘圖片沒有加入');
            break;
          }
          const image = await ui.loadImage(file);
          const embedding = await models.embed(model.extractor, image);
          if (startedAt !== epoch) {
            return;
          }
          setModel(knn.addSample(model, classId, embedding));
          added += 1;
        } catch (error) {
          problems.push(ui.errorMessage(error));
        }
      }
      if (added > 0) {
        ui.toast(`已加入 ${added} 張圖片`, 'success');
        context.requestRerun();
      }
      if (problems.length > 0) {
        const more = problems.length > 1 ? `（另有 ${problems.length - 1} 個問題）` : '';
        ui.toast(`${problems[0]}${more}`, 'error');
      }
    }

    function clearClass(target) {
      if (target.samples.length && !window.confirm(`確定要清空「${target.name}」的 ${target.samples.length} 張樣本嗎？`)) {
        return;
      }
      setModel(knn.clearSamples(model, target.id));
      context.requestRerun();
    }

    function deleteClass(target) {
      if (target.samples.length && !window.confirm(`確定要刪除類別「${target.name}」嗎？`)) {
        return;
      }
      if (collectingId === target.id) {
        collectingId = null;
      }
      epoch += 1;
      setModel(knn.removeClass(model, target.id), true);
      context.requestRerun();
    }

    function collectButton(classId) {
      return ui.el('button', {
        className: 'btn small primary',
        text: '按住收集',
        attrs: { type: 'button', title: '攝影機：按住不放可連續收集；圖片：點一下加入目前畫面' },
        on: {
          pointerdown: (event) => startCollect(classId, event),
          click: (event) => {
            // detail 為 0 代表用鍵盤觸發；滑鼠則只有在「按住期間沒有處理過」時才補加一張
            if (event.detail === 0 || !holdHandled) {
              addCurrentFrame(classId);
            }
          },
          contextmenu: (event) => event.preventDefault(),
        },
      });
    }

    function fileButton(classId) {
      const input = ui.el('input', {
        className: 'visually-hidden',
        attrs: { type: 'file', accept: media.ALLOWED_TYPES.join(','), multiple: '' },
        on: {
          change: (event) => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            addFromFiles(classId, files);
          },
        },
      });
      return ui.el('label', { className: 'btn small', text: '加入圖片' }, [input]);
    }

    function classRow(target) {
      const count = ui.el('span', { className: 'class-count' });
      const row = ui.el('li', { className: 'class-row' }, [
        ui.el('div', { className: 'class-head' }, [
          ui.el('span', { className: 'swatch', style: { '--swatch': detection.colorForLabel(target.name) } }),
          ui.el('strong', { className: 'class-name', text: target.name }),
          count,
        ]),
        ui.el('div', { className: 'class-actions' }, [
          collectButton(target.id),
          fileButton(target.id),
          ui.el('button', {
            className: 'btn small',
            text: '清空',
            attrs: { type: 'button' },
            on: { click: () => clearClass(model.classes.find((c) => c.id === target.id)) },
          }),
          ui.el('button', {
            className: 'btn small danger',
            text: '刪除',
            attrs: { type: 'button' },
            on: { click: () => deleteClass(model.classes.find((c) => c.id === target.id)) },
          }),
        ]),
      ]);
      return { row, count };
    }

    function renderClasses() {
      const built = model.classes.map((c) => ({ id: c.id, ...classRow(c) }));
      rows = new Map(built.map((b) => [b.id, b]));
      classList.replaceChildren(...built.map((b) => b.row));
      updateCounts();
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      try {
        setModel(knn.addClass(model, nameInput.value), true);
        nameInput.value = '';
      } catch (error) {
        ui.toast(ui.errorMessage(error), 'error');
      }
      nameInput.focus();
    });

    kInput.addEventListener('input', () => {
      kValue.textContent = String(currentK());
      context.requestRerun();
    });

    exportButton.addEventListener('click', () => {
      const blob = new Blob([knn.serialize(model)], { type: 'application/json' });
      ui.downloadBlob(blob, `自訂辨識模型-${history.fileStamp(Date.now())}.json`);
    });

    importInput.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) {
        return;
      }
      if (file.size > MAX_MODEL_BYTES) {
        ui.toast('模型檔太大，無法匯入', 'error');
        return;
      }
      try {
        const next = knn.deserialize(await file.text());
        if (!catalog.MODELS.some((m) => m.capability === 'custom' && m.key === next.extractor)) {
          throw new Error(`這個模型檔使用的特徵模型（${next.extractor || '未標示'}）本系統沒有提供`);
        }
        if (knn.totalSamples(model) > 0 && !window.confirm('匯入會取代目前所有的類別與樣本，確定要繼續嗎？')) {
          return;
        }
        collectingId = null;
        epoch += 1;
        setModel(next, true);
        if (picker.key() !== next.extractor) {
          picker.set(next.extractor);
          onSettingsChange({ rerun: true, reload: true });
        }
        ui.toast(`已匯入 ${next.classes.length} 個類別、${knn.totalSamples(next)} 張樣本`, 'success');
        context.requestRerun();
      } catch (error) {
        ui.toast(ui.errorMessage(error), 'error');
      }
    });

    window.addEventListener('pointerup', stopCollect);
    window.addEventListener('pointercancel', stopCollect);
    window.addEventListener('blur', stopCollect);

    picker.onChange((spec) => {
      try {
        epoch += 1;
        setModel(knn.withExtractor(model, spec.key));
        onSettingsChange({ rerun: true, reload: true });
      } catch (error) {
        picker.set(model.extractor);
        ui.toast(ui.errorMessage(error), 'error');
      }
    });

    renderClasses();
    updateHint();

    function collectFrom(embedding) {
      const next = knn.addSample(model, collectingId, embedding);
      holdHandled = true;
      if (next === model) {
        stopCollect();
        ui.toast('這個類別的樣本已達上限', 'warn');
        return;
      }
      holdCollected += 1;
      setModel(next);
    }

    return Object.freeze({
      id: 'custom',
      title: '自訂辨識',
      picker,
      loadingText: '正在載入 DINOv3 特徵模型…',
      ensureReady: () => models.load(model.extractor),
      async infer(source) {
        const embedding = await models.embed(model.extractor, source);
        if (model.dim !== null && embedding.length !== model.dim) {
          return {
            prediction: null,
            warning: `樣本的特徵維度（${model.dim}）與目前載入的模型（${embedding.length}）不同，請清空後重新收集。`,
          };
        }
        if (collectingId !== null) {
          collectFrom(embedding);
        }
        const prediction = knn.canPredict(model) ? knn.predict(model, embedding, currentK()) : null;
        return { prediction, warning: '' };
      },
      draw(stage, result) {
        if (result.prediction) {
          stage.drawBanner(result.prediction.name, detection.formatPercent(result.prediction.confidences[0].confidence));
        }
      },
      render(result) {
        if (result.warning) {
          ui.emptyState(resultNode, result.warning);
          return;
        }
        if (!result.prediction) {
          ui.emptyState(resultNode, '還沒有樣本，請先收集。');
          return;
        }
        ui.renderBars(
          resultNode,
          result.prediction.confidences.map((c, index) => ({
            label: c.name,
            value: c.confidence,
            color: detection.colorForLabel(c.name),
            highlight: index === 0,
          })),
        );
      },
      summarize(result) {
        if (!result.prediction) {
          return '尚未訓練';
        }
        return `${result.prediction.name} ${detection.formatPercent(result.prediction.confidences[0].confidence)}`;
      },
      reset() {
        ui.emptyState(resultNode, '等待影像…');
      },
      setSettingsListener(listener) {
        onSettingsChange = listener;
      },
      /** 目前收集的樣本數：重新整理頁面前提醒使用者先匯出。 */
      sampleCount: () => knn.totalSamples(model),
      deactivate: stopCollect,
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createCustomMode });
})(self);
