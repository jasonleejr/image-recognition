/**
 * 主程式：串接影像來源 → 辨識模式 → 畫面繪製 → 辨識紀錄。
 *
 * 運作流程：
 *   1. requestAnimationFrame 迴圈每一幀把影像畫到畫布上。
 *   2. 上一次辨識完成後，才把目前畫面交給「目前的模式」辨識（避免排隊塞車）。
 *   3. 辨識結果交給模式自己畫框、更新右側面板。
 */
(function (root) {
  'use strict';

  const { metrics, media, history, catalog } = root.VisionCore;
  const App = root.VisionApp;
  const { ui, models } = App;

  const ERROR_REPEAT_MS = 5000;
  const FLASH_MS = 250;
  /** 「上次跳掉」的說明比較長，顯示久一點。 */
  const CRASH_TOAST_MS = 12000;
  /** 手機上兩次攝影機辨識之間至少隔多久（毫秒）。 */
  const CAMERA_GAP_MS = 80;
  const GPU_NAME = 'GPU（WebGPU）';

  const dom = Object.freeze({
    video: ui.$('#video'),
    canvas: ui.$('#stage'),
    viewer: ui.$('#viewer'),
    placeholder: ui.$('#placeholder'),
    fps: ui.$('#fps'),
    cameraButton: ui.$('#btn-camera'),
    cameraSelect: ui.$('#camera-select'),
    fileInput: ui.$('#file-input'),
    mirror: ui.$('#mirror'),
    pauseButton: ui.$('#btn-pause'),
    snapshotButton: ui.$('#btn-snapshot'),
    downloadButton: ui.$('#btn-download'),
    tabList: ui.$('[role="tablist"]'),
    tabs: Array.from(document.querySelectorAll('[role="tab"]')),
    panels: Array.from(document.querySelectorAll('[data-panel]')),
    gate: ui.$('#gate'),
    gateTitle: ui.$('#gate-title'),
    gateText: ui.$('#gate-text'),
    gateAccept: ui.$('#gate-accept'),
    gateLight: ui.$('#gate-light'),
  });

  const source = App.createSource(dom.video, { onCameraLost: handleCameraLost });
  const stage = App.createStage(dom.canvas, { constrained: App.deviceProfile.constrained });
  const historyPanel = App.createHistoryPanel();

  let app = Object.freeze({
    modeId: 'detect',
    paused: false,
    busy: false,
    dirty: false,
    rerun: false,
    logNext: false,
    result: null,
    resultMode: null,
    sourceVersion: 0,
    nextRunAt: 0,
    fps: metrics.createFpsMeter(),
    lastError: Object.freeze({ message: '', time: 0 }),
  });

  function setApp(patch) {
    app = Object.freeze({ ...app, ...patch });
  }

  function sourceInfo() {
    return { kind: source.kind(), element: source.isReady() ? source.element() : null };
  }

  /** 設定改變時重新辨識：圖片或暫停中的攝影機需要手動觸發，播放中的攝影機會自動更新。 */
  function requestRerun() {
    const still = source.kind() === 'image' || (source.kind() === 'camera' && app.paused);
    setApp({ dirty: true, rerun: app.rerun || still });
  }

  const modes = Object.freeze({
    detect: App.createDetectMode(),
    find: App.createFindMode(),
    classify: App.createClassifyMode(),
    describe: App.createDescribeMode(),
    custom: App.createCustomMode({ getSource: sourceInfo, requestRerun }),
  });

  function currentMode() {
    return modes[app.modeId];
  }

  function showError(message) {
    setApp({ lastError: Object.freeze({ message, time: Date.now() }) });
    ui.toast(message, 'error');
  }

  /** 使用者操作造成的錯誤：每次都要顯示，否則使用者會以為按鈕沒反應。 */
  function notifyError(error) {
    showError(ui.errorMessage(error));
  }

  /** 辨識迴圈中的錯誤：相同訊息在短時間內只提示一次，避免每一幀都跳出訊息。 */
  function reportLoopError(error) {
    const message = ui.errorMessage(error);
    const isRepeat = message === app.lastError.message && Date.now() - app.lastError.time < ERROR_REPEAT_MS;
    if (!isRepeat) {
      showError(message);
    }
  }

  /**
   * 大型模型第一次使用前，在畫面上方顯示下載確認，而不是直接開始下載。
   * @param {object} mode
   * @param {{ spec: object, device: string }} error ConsentRequiredError
   * @param {{ background: boolean, fromFile: boolean, gpu: string }} runtime models.cpuRuntime() 的結果
   */
  function showGate(mode, error, runtime) {
    const spec = error.spec;
    const light = catalog.modelsFor(spec.capability).find((m) => m.tier === 'light' && m.key !== spec.key);
    const lightDevice = light ? models.knownDevice(light) : null;
    dom.gateTitle.textContent = `${mode.title}：第一次使用需要下載模型`;
    // CPU 模式的大型模型：照實說會很慢、會不會卡住畫面，讓使用者自己決定要不要先用輕量版；
    // iPhone／iPad 另有寫給它的說明（重點是記憶體可能不夠，電腦用的 start.bat 建議不適用）
    const slowOnCpu = catalog.isSlowOnCpu(spec, error.device);
    const cpuWarningFor = () => (App.deviceProfile.appleMobile ? catalog.appleMobileWarningText() : catalog.cpuWarningText(runtime));
    const cpuWarning = slowOnCpu ? cpuWarningFor() : '';
    // 手機、平板或記憶體較少的裝置：說明為什麼預設用輕量版，或提醒最強版可能載不動
    const best = catalog.modelsFor(spec.capability).find((m) => m.tier === 'best');
    const bestAvailable = !(App.deviceProfile.appleMobile && best && catalog.isBlockedOnAppleMobile(best));
    const deviceNote = catalog.deviceNoteText(spec, App.deviceProfile.constrained, { bestAvailable });
    dom.gateText.textContent =
      `${spec.name}（${catalog.formatScore(spec.score)}）約 ${catalog.formatSize(catalog.downloadMB(spec, error.device))}。` +
      '下載一次後會存在瀏覽器快取，之後不必重新下載。影像仍然只在你的裝置上處理。' +
      deviceNote +
      cpuWarning;
    dom.gateText.dataset.tone = catalog.gateTone({ cpuWarning, model: spec, constrained: App.deviceProfile.constrained });
    dom.gateLight.hidden = !light;
    dom.gateLight.textContent = light ? `改用輕量版 ${light.name}（${catalog.formatSize(catalog.downloadMB(light, lightDevice))}）` : '';
    dom.gate.dataset.key = spec.key;
    dom.gate.dataset.light = light ? light.key : '';
    dom.gate.hidden = false;
  }

  function hideGate() {
    dom.gate.hidden = true;
  }

  /** 狀態列的「在哪裡執行」：顯示卡或 CPU，以及是不是在背景執行。 */
  async function backendText(key, device) {
    const inWorker = await models.inWorker(key);
    if (inWorker) {
      return device === 'webgpu' ? `${GPU_NAME} · 背景執行` : 'CPU · 背景執行';
    }
    const base = device === 'webgpu' ? GPU_NAME : catalog.cpuRuntimeText(await models.cpuRuntime());
    // 本來要在背景執行緒、卻改回主執行緒時照實說明（畫面可能比較不順）
    const reason = await models.fallbackReason(key);
    return reason ? `${base} · 背景執行緒無法啟動${reason}` : base;
  }

  async function loadModeModel(mode) {
    hideGate();
    ui.setStatus(mode.loadingText, 'busy');
    try {
      await models.initBackend();
      await mode.ensureReady();
      if (mode.id === app.modeId) {
        const device = await models.deviceOf(mode.picker.key());
        const backend = await backendText(mode.picker.key(), device);
        ui.setStatus(`${mode.title}就緒 · ${mode.picker.current().name} · ${backend}`, 'ready');
        Object.values(modes).forEach((m) => m.picker.refresh());
        requestRerun();
      }
    } catch (error) {
      if (mode.id !== app.modeId) {
        return;
      }
      if (models.isConsentError(error)) {
        ui.setStatus('等待確認下載', 'info');
        showGate(mode, error, await models.cpuRuntime());
        return;
      }
      ui.setStatus('模型載入失敗', 'error');
      notifyError(error);
    }
  }

  function record(mode, result) {
    historyPanel.add({ time: Date.now(), mode: mode.title, source: source.label(), result: mode.summarize(result) });
  }

  function updateControls() {
    const kind = source.kind();
    const hasSource = kind !== 'none';
    dom.cameraButton.textContent = kind === 'camera' ? '關閉攝影機' : '開啟攝影機';
    dom.pauseButton.disabled = kind !== 'camera';
    dom.pauseButton.textContent = app.paused ? '繼續' : '暫停';
    dom.mirror.disabled = kind !== 'camera';
    dom.snapshotButton.disabled = !hasSource;
    dom.downloadButton.disabled = !hasSource;
    dom.placeholder.hidden = hasSource;
    dom.canvas.hidden = !hasSource;
    if (!hasSource || kind === 'image') {
      dom.fps.textContent = '';
    }
  }

  function setPaused(paused) {
    setApp({ paused });
    if (source.kind() === 'camera') {
      if (paused) {
        dom.video.pause();
        models.markIdle();
      } else {
        dom.video.play().catch(notifyError);
      }
    }
    updateControls();
  }

  function onSourceChanged() {
    setApp({
      result: null,
      resultMode: null,
      dirty: true,
      paused: false,
      logNext: false,
      rerun: source.kind() === 'image',
      sourceVersion: app.sourceVersion + 1,
      fps: metrics.createFpsMeter(),
    });
    currentMode().reset();
    updateControls();
    models.markIdle();
  }

  function redraw() {
    stage.prepare(source.size(), source.kind() === 'camera' && dom.mirror.checked);
    stage.drawFrame(source.element());
    const mode = currentMode();
    if (app.result && app.resultMode === mode.id) {
      // 物件偵測在攝影機播放時會讓框平滑地滑到新位置，需要知道現在是不是播放中、現在幾點
      mode.draw(stage, app.result, { live: source.kind() === 'camera' && !app.paused, now: performance.now() });
    }
    setApp({ dirty: false });
  }

  function showFps(kind) {
    dom.fps.textContent = kind === 'camera' && app.fps.fps > 0 ? `${app.fps.fps.toFixed(1)} 次/秒` : '';
  }

  async function runInference() {
    const mode = currentMode();
    const element = source.element();
    const kind = source.kind();
    const version = app.sourceVersion;
    // 等待模型或辨識的期間，使用者可能已經換了模式或影像來源；那樣的話這次結果（或錯誤）就作廢。
    const isCurrent = () => mode.id === app.modeId && version === app.sourceVersion;
    setApp({ busy: true, rerun: false });
    try {
      await mode.ensureReady();
      if (!isCurrent()) {
        return;
      }
      // 手機上先記下「正在用哪個模型辨識」：如果這張辨識到一半分頁被系統關掉，下次開頁就會改用更省記憶體的做法
      // 用模型實際使用的裝置（顯示卡失敗時會改用 CPU），而不是預估值
      const spec = mode.picker.current();
      const device = (await models.deviceOf(spec.key)) || models.knownDevice(spec);
      const step = { kind: 'infer', model: spec.name, device };
      const result = await models.guarded(step, () => mode.infer(element));
      if (!isCurrent()) {
        return;
      }
      setApp({ result, resultMode: mode.id, dirty: true, fps: metrics.tickFps(app.fps, performance.now()) });
      mode.render(result);
      showFps(kind);
      if (app.logNext) {
        setApp({ logNext: false });
        record(mode, result);
      }
    } catch (error) {
      // 換了模型、舊的模型已釋放：不是錯誤，下一格會用新的模型繼續
      if (!isCurrent() || models.isConsentError(error) || models.isReleasedError(error)) {
        return;
      }
      setApp({ logNext: false });
      reportLoopError(error);
      if (kind === 'camera') {
        setPaused(true);
      }
    } finally {
      // 手機上攝影機連續辨識時，兩次之間留一點空檔，讓畫面有時間更新（顯示卡同時要畫攝影機畫面）
      const gap = kind === 'camera' && App.deviceProfile.constrained ? CAMERA_GAP_MS : 0;
      setApp({ busy: false, nextRunAt: performance.now() + gap });
    }
  }

  function frame() {
    requestAnimationFrame(frame);
    if (!source.isReady()) {
      return;
    }
    const live = source.kind() === 'camera' && !app.paused;
    if (live || app.dirty) {
      redraw();
    }
    if (!app.busy && (live || app.rerun) && performance.now() >= app.nextRunAt) {
      runInference();
    }
  }

  function switchMode(id) {
    if (!modes[id]) {
      return;
    }
    currentMode().deactivate();
    setApp({ modeId: id, result: null, resultMode: null });
    dom.tabs.forEach((tab) => {
      const active = tab.dataset.mode === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    dom.panels.forEach((panel) => {
      panel.hidden = panel.dataset.panel !== id;
    });
    modes[id].reset();
    requestRerun();
    loadModeModel(modes[id]);
  }

  async function refreshCameraList() {
    const cameras = await source.listCameras();
    const currentId = source.currentDeviceId();
    const options = cameras.map((camera, index) =>
      ui.el('option', { text: camera.label || `攝影機 ${index + 1}`, attrs: { value: camera.deviceId } }),
    );
    dom.cameraSelect.replaceChildren(...options);
    dom.cameraSelect.value = currentId;
    dom.cameraSelect.hidden = cameras.length < 2;
  }

  function setCameraControlsDisabled(disabled) {
    dom.cameraButton.disabled = disabled;
    dom.cameraSelect.disabled = disabled;
  }

  async function startCamera(deviceId) {
    const kindBefore = source.kind();
    setCameraControlsDisabled(true);
    try {
      const started = await source.startCamera(deviceId);
      if (started) {
        onSourceChanged();
      }
    } catch (error) {
      notifyError(error);
      if (source.kind() !== kindBefore) {
        onSourceChanged();
      }
    }
    try {
      // 不論成功或失敗都重新整理選單，讓它顯示「實際正在使用」的攝影機
      if (source.kind() === 'camera') {
        await refreshCameraList();
      }
    } catch (error) {
      notifyError(error);
    } finally {
      setCameraControlsDisabled(false);
    }
  }

  function handleCameraLost() {
    onSourceChanged();
    ui.toast('攝影機已中斷連線', 'warn');
  }

  function toggleCamera() {
    if (source.kind() === 'camera') {
      source.stop();
      onSourceChanged();
      return;
    }
    startCamera(dom.cameraSelect.value || undefined);
  }

  async function handleImageFile(file) {
    const check = media.validateImageFile(file);
    if (!check.ok) {
      ui.toast(check.message, 'error');
      return;
    }
    try {
      const image = await ui.loadImage(file);
      source.useImage(image, file.name);
      onSourceChanged();
      setApp({ logNext: true });
    } catch (error) {
      notifyError(error);
    }
  }

  function snapshot() {
    const mode = currentMode();
    if (!app.result || app.resultMode !== mode.id) {
      ui.toast('目前還沒有辨識結果可以記錄', 'warn');
      return;
    }
    record(mode, app.result);
    dom.viewer.classList.add('is-flash');
    setTimeout(() => dom.viewer.classList.remove('is-flash'), FLASH_MS);
    ui.toast('已加入辨識紀錄', 'success');
  }

  async function downloadSnapshot() {
    try {
      const blob = await stage.toBlob();
      ui.downloadBlob(blob, `辨識截圖-${history.fileStamp(Date.now())}.png`);
    } catch (error) {
      notifyError(error);
    }
  }

  /**
   * 自訂類別、樣本與辨識紀錄只存在記憶體裡，重新整理或關閉就會清空。
   * 還有資料時，讓瀏覽器先跳出「確定要離開嗎？」（瀏覽器不允許自訂文字，所以說明寫在 README 與記憶體不足的提示裡）。
   */
  function confirmLeave(event) {
    const unsaved = history.unsavedSummary({ samples: modes.custom.sampleCount(), records: historyPanel.count() });
    if (unsaved) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  function onTabKey(event) {
    const keys = { ArrowRight: 1, ArrowLeft: -1 };
    if (!(event.key in keys)) {
      return;
    }
    const index = dom.tabs.findIndex((tab) => tab.dataset.mode === app.modeId);
    const next = dom.tabs[(index + keys[event.key] + dom.tabs.length) % dom.tabs.length];
    next.focus();
    switchMode(next.dataset.mode);
  }

  function bindDropAndPaste() {
    dom.viewer.addEventListener('dragover', (event) => {
      event.preventDefault();
      dom.viewer.classList.add('is-dragging');
    });
    dom.viewer.addEventListener('dragleave', () => dom.viewer.classList.remove('is-dragging'));
    dom.viewer.addEventListener('drop', (event) => {
      event.preventDefault();
      dom.viewer.classList.remove('is-dragging');
      const file = event.dataTransfer && event.dataTransfer.files[0];
      if (file) {
        handleImageFile(file);
      }
    });
    document.addEventListener('paste', (event) => {
      const file = event.clipboardData && event.clipboardData.files[0];
      if (file) {
        handleImageFile(file);
      }
    });
  }

  function bindEvents() {
    dom.cameraButton.addEventListener('click', toggleCamera);
    dom.cameraSelect.addEventListener('change', () => {
      if (source.kind() === 'camera') {
        startCamera(dom.cameraSelect.value);
      }
    });
    dom.fileInput.addEventListener('change', () => {
      const file = dom.fileInput.files && dom.fileInput.files[0];
      dom.fileInput.value = '';
      if (file) {
        handleImageFile(file);
      }
    });
    dom.mirror.addEventListener('change', () => setApp({ dirty: true }));
    dom.pauseButton.addEventListener('click', () => setPaused(!app.paused));
    dom.snapshotButton.addEventListener('click', snapshot);
    dom.downloadButton.addEventListener('click', downloadSnapshot);
    dom.tabs.forEach((tab) => tab.addEventListener('click', () => switchMode(tab.dataset.mode)));
    dom.tabList.addEventListener('keydown', onTabKey);
    window.addEventListener('pagehide', () => source.stop());
    window.addEventListener('beforeunload', confirmLeave);
    bindDropAndPaste();
    bindGate();

    models.onProgress(({ name, percent }) => {
      ui.setStatus(`正在下載 ${name}… ${Math.floor(percent)}%`, 'busy');
    });

    Object.values(modes).forEach((mode) => {
      mode.setSettingsListener(({ rerun, reload }) => {
        if (reload) {
          setApp({ result: null, resultMode: null });
          loadModeModel(mode);
        }
        if (rerun) {
          requestRerun();
          return;
        }
        setApp({ dirty: true });
        if (app.result && app.resultMode === mode.id) {
          mode.render(app.result);
        }
      });
    });
  }

  function bindGate() {
    dom.gateAccept.addEventListener('click', () => {
      models.approve(dom.gate.dataset.key);
      loadModeModel(currentMode());
    });
    dom.gateLight.addEventListener('click', () => {
      const key = dom.gate.dataset.light;
      if (!key) {
        return;
      }
      const select = ui.$(`#${currentMode().id}-model`);
      select.value = key;
      hideGate();
      // 透過 change 事件走一般的「換模型」流程（自訂辨識會檢查是否已有樣本）
      select.dispatchEvent(new Event('change'));
    });
  }

  bindEvents();
  const crashText = models.lastCrashMessage();
  if (crashText) {
    ui.toast(crashText, 'warn', CRASH_TOAST_MS);
  }
  App.renderSourcesPanel(ui.$('#sources-body'));
  switchMode('detect');
  updateControls();
  requestAnimationFrame(frame);
})(self);
