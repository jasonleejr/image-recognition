/**
 * 雲端辨識頁（scan.html）：鏡頭 → 按快門定格 → 把那一張畫面送到 Claude → 回答一個字一個字出現 → 可以再追問。
 *
 * 這裡只做畫面與網路：請求怎麼組、串流怎麼讀、錯誤怎麼說明都在 js/core/cloud.js（純函式，有測試）。
 *
 * 金鑰：使用者自己貼上的 API 金鑰只放進送往 api.anthropic.com 的請求標頭；不寫進網址、不印到 console、
 * 不放進畫面。預設存在這台裝置的 localStorage（下次不必再貼），也可以選擇只留在這次開頁的記憶體裡。
 * 頁面的 CSP 只允許執行本站的程式、只允許連到官方 API。
 * 影像：只有按下快門、從相簿選照片、或追問時，那一張才會送出去，送出前縮到最長邊 1280 像素。
 */
(function (root) {
  'use strict';

  // 被別的網頁用 iframe 嵌入時不顯示：避免使用者被誘導按下快門、花掉自己的額度
  if (root.top !== root.self) {
    document.documentElement.style.display = 'none';
    return;
  }

  const { cloud, media } = root.VisionCore;
  const { ui } = root.VisionApp;

  const KEY_STORAGE = 'vision.cloud.key';
  const MODEL_STORAGE = 'vision.cloud.model';
  const JPEG_TYPE = 'image/jpeg';
  const JPEG_QUALITY = 0.85;
  /** 這麼久沒有收到任何資料就放棄這次請求（毫秒）：連線卡住時不會一直停在「辨識中」。 */
  const STALL_MS = 30000;
  const HINT_READY = '按下快門，這一格會傳到 Claude 辨識';
  const HINT_BUSY = '辨識中…';
  const HINT_DONE = '可以再問一句，或繼續掃描';
  const HINT_FAILED = '這次沒有成功，可以再試一次';
  const HINT_NO_KEY = '先貼上 API 金鑰才能辨識';
  const HINT_CAMERA_RETRY = '按中間的按鈕重新開啟鏡頭，或按「相簿」選照片。';
  const TITLE_FAILED = '沒有辨識結果';
  const NOTE_CUT_OFF = '連線中斷了，回答可能不完整。';
  const NOTE_EMPTY = '模型沒有回答，請再試一次。';

  const dom = Object.freeze({
    stage: ui.$('#stage'),
    video: ui.$('#video'),
    still: ui.$('#still'),
    chip: ui.$('#chip'),
    controls: ui.$('#controls'),
    shutter: ui.$('#shutter'),
    flip: ui.$('#flip'),
    fileInput: ui.$('#file-input'),
    sheet: ui.$('#answer'),
    scroll: ui.$('#answer-scroll'),
    title: ui.$('#answer-title'),
    body: ui.$('#answer-body'),
    thread: ui.$('#answer-thread'),
    note: ui.$('#answer-note'),
    meta: ui.$('#answer-meta'),
    askForm: ui.$('#ask-form'),
    askInput: ui.$('#ask-input'),
    askSend: ui.$('#ask-send'),
    retry: ui.$('#retry'),
    resume: ui.$('#resume'),
    settings: ui.$('#settings'),
    settingsForm: ui.$('#settings-form'),
    keyInput: ui.$('#key-input'),
    remember: ui.$('#remember-key'),
    modelSelect: ui.$('#model-select'),
    settingsError: ui.$('#settings-error'),
    forgetKey: ui.$('#forget-key'),
  });

  const source = root.VisionApp.createSource(dom.video, { onCameraLost: handleCameraLost });

  /**
   * image：定格的那一張（{ base64, mediaType }）；answer：第一次辨識的回答；context：追問時附上的先前內容；
   * request：進行中的請求（用來取消）；memoryKey：這次開頁用的金鑰（選擇不存在這台裝置時只有這裡有）。
   */
  let state = Object.freeze({ facing: 'environment', image: null, answer: '', context: '', busy: false, request: null, memoryKey: '' });

  function setState(patch) {
    state = Object.freeze({ ...state, ...patch });
  }

  function readStored(name) {
    try {
      return root.localStorage.getItem(name) || '';
    } catch (error) {
      return '';
    }
  }

  /** @returns {boolean} 有沒有真的存進去（隱私模式可能不讓存） */
  function writeStored(name, value) {
    try {
      if (value) {
        root.localStorage.setItem(name, value);
      } else {
        root.localStorage.removeItem(name);
      }
      return true;
    } catch (error) {
      return false;
    }
  }

  const currentKey = () => state.memoryKey || readStored(KEY_STORAGE);
  const currentModel = () => cloud.findModel(readStored(MODEL_STORAGE)).id;

  function showHint(text, tone = '') {
    dom.chip.textContent = text;
    dom.chip.dataset.tone = tone;
  }

  /** 鏡頭沒有開著時，快門變成「開啟鏡頭」：權限被拒、鏡頭中斷或從上一頁回來時，都有路可以走。 */
  function refreshControls() {
    const live = source.kind() === 'camera';
    dom.shutter.disabled = state.busy;
    dom.shutter.classList.toggle('is-idle', !live);
    dom.shutter.setAttribute('aria-label', live ? '辨識這個畫面' : '開啟鏡頭');
    dom.flip.hidden = !live;
    dom.askSend.disabled = state.busy;
    document.body.classList.toggle('is-busy', state.busy);
  }

  function setBusy(busy, request) {
    setState({ busy, request });
    refreshControls();
  }

  function cancelRequest() {
    if (state.request) {
      state.request.abort();
    }
  }

  async function startCamera({ flip = false } = {}) {
    try {
      await source.startCamera(undefined, { facing: state.facing, releaseFirst: flip });
      showHint(HINT_READY);
    } catch (error) {
      showHint(`${ui.errorMessage(error)}${HINT_CAMERA_RETRY}`, 'error');
    }
    refreshControls();
  }

  function handleCameraLost() {
    showHint(`鏡頭中斷了。${HINT_CAMERA_RETRY}`, 'error');
    refreshControls();
  }

  /**
   * 把鏡頭畫面或一張照片縮小後轉成 JPEG（重新編碼也順便拿掉照片裡的位置等資訊）。
   * @param {CanvasImageSource} element
   * @param {number} width 原本的寬
   * @param {number} height 原本的高
   * @returns {{ dataUrl: string, image: { base64: string, mediaType: string } }}
   */
  function capture(element, width, height) {
    const size = cloud.captureSize(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext('2d').drawImage(element, 0, 0, size.width, size.height);
    const dataUrl = canvas.toDataURL(JPEG_TYPE, JPEG_QUALITY);
    return { dataUrl, image: { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), mediaType: JPEG_TYPE } };
  }

  function clearAnswer() {
    dom.title.textContent = '';
    dom.body.textContent = '';
    dom.thread.replaceChildren();
    dom.meta.textContent = '';
    dom.note.hidden = true;
    dom.retry.hidden = true;
    dom.askInput.value = '';
  }

  /** 畫面定格在這一張，結果卡滑上來。 */
  function freeze(shot) {
    cancelRequest();
    setState({ image: shot.image, answer: '', context: '' });
    clearAnswer();
    dom.still.src = shot.dataUrl;
    dom.still.hidden = false;
    dom.video.pause();
    dom.sheet.hidden = false;
    document.body.classList.add('is-frozen');
    // 快門那一排這時是看不見的，不能讓鍵盤或讀屏軟體還點得到
    dom.controls.inert = true;
    dom.resume.focus({ preventScroll: true });
  }

  function resume() {
    cancelRequest();
    setState({ image: null, answer: '', context: '' });
    dom.sheet.hidden = true;
    dom.still.hidden = true;
    dom.still.removeAttribute('src');
    document.body.classList.remove('is-frozen');
    dom.controls.inert = false;
    if (source.kind() === 'camera') {
      dom.video.play().catch(() => startCamera());
      showHint(HINT_READY);
    } else if (currentKey()) {
      startCamera();
    }
    refreshControls();
  }

  /** 失敗的原因包成 Error，訊息就是要給使用者看的說明。 */
  function failure(info) {
    return new Error(cloud.errorText(info));
  }

  async function readFailure(response) {
    try {
      const body = await response.json();
      return { status: response.status, type: body && body.error && body.error.type, message: body && body.error && body.error.message };
    } catch (error) {
      return { status: response.status };
    }
  }

  /** 太久沒有收到任何資料就取消請求；收到資料時 reset()。 */
  function createWatchdog(controller) {
    let stalled = false;
    let timer = 0;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, STALL_MS);
    };
    reset();
    return { reset, stop: () => clearTimeout(timer), stalled: () => stalled };
  }

  /**
   * 逐段讀取串流，每多一點文字就呼叫 onText。網路中途斷掉（或太久沒有資料）時，回傳已經收到的部分
   * （done 是 false，畫面會說明回答可能不完整）；使用者自己取消時才丟出錯誤。
   */
  async function readStream(response, { onText, controller, watchdog }) {
    const reader = cloud.createStreamReader();
    const accept = (current) => {
      if (current.error) {
        throw failure(current.error);
      }
      onText(current.text);
      return current;
    };
    if (!response.body) {
      reader.push(await response.text());
      return accept(reader.end());
    }
    const chunks = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      let chunk;
      try {
        chunk = await chunks.read();
      } catch (error) {
        if (controller.signal.aborted && !watchdog.stalled()) {
          throw error;
        }
        return reader.current();
      }
      if (chunk.done) {
        reader.push(decoder.decode());
        return accept(reader.end());
      }
      watchdog.reset();
      accept(reader.push(decoder.decode(chunk.value, { stream: true })));
    }
  }

  /** 送出一次請求並讀完回答。金鑰只出現在這個請求的標頭裡。 */
  async function requestAnswer({ key, model, question, controller, watchdog, onText }) {
    const body = cloud.buildRequest({ model, image: state.image, question, previousAnswer: state.context });
    let response;
    try {
      response = await fetch(cloud.API_URL, {
        method: 'POST',
        headers: cloud.buildHeaders(key, model),
        body: JSON.stringify(body),
        signal: controller.signal,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      throw failure(watchdog.stalled() ? { timeout: true } : { network: true });
    }
    if (!response.ok) {
      throw failure(await readFailure(response));
    }
    return readStream(response, { onText, controller, watchdog });
  }

  /** 追問時在結果卡裡加一組「問題／回答」，回傳要寫入回答的元素。 */
  function addQuestion(question) {
    const answer = ui.el('p', { className: 'qa-answer' });
    dom.thread.append(ui.el('p', { className: 'qa-question', text: question }), answer);
    return answer;
  }

  function showText(target, text, first) {
    if (first) {
      const { title, body } = cloud.splitAnswer(text);
      dom.title.textContent = title;
      dom.body.textContent = body;
    } else {
      target.textContent = text;
    }
    dom.scroll.scrollTop = dom.scroll.scrollHeight;
  }

  function showNote(text) {
    dom.note.textContent = text;
    dom.note.hidden = !text;
    dom.scroll.scrollTop = dom.scroll.scrollHeight;
  }

  /** 回答結束：說明不正常的結束原因，顯示這次實際的用量與費用，記下追問要用的內容。 */
  function finish(final, model, question) {
    showNote(cloud.stopText(final.stopReason) || (final.done ? '' : NOTE_CUT_OFF) || (final.text ? '' : NOTE_EMPTY));
    const usage = `輸入 ${final.usage.inputTokens.toLocaleString('zh-TW')}／輸出 ${final.usage.outputTokens.toLocaleString('zh-TW')} tokens`;
    // 原本的模型拒絕、由伺服器換另一個模型回答時，價格不同，就不估費用
    const served = cloud.answeredByOther(model, final.model) ? `由 ${final.model} 回答` : cloud.formatCost(cloud.estimateCost(model, final.usage));
    dom.meta.textContent = [cloud.findModel(model).name, usage, served].filter(Boolean).join(' · ');
    if (!final.text) {
      return;
    }
    const context = question ? `${state.context}\n\n（接著問：${question}）\n${final.text}` : final.text;
    setState(question ? { context } : { answer: final.text, context });
  }

  /** 一次請求結束後的畫面：第一次辨識沒有結果時，提供「再試一次」。 */
  function settle(first, answered) {
    setBusy(false, null);
    // 已經按了「繼續掃描」的話，提示維持在「按下快門…」
    if (!state.image) {
      return;
    }
    const failedFirst = first && !answered;
    dom.retry.hidden = !failedFirst;
    if (failedFirst && !dom.title.textContent) {
      dom.title.textContent = TITLE_FAILED;
    }
    showHint(failedFirst ? HINT_FAILED : HINT_DONE);
  }

  /**
   * 辨識定格的這一張（question 是空字串），或針對它追問。
   * @param {string} question
   */
  async function ask(question) {
    const key = currentKey();
    if (!key) {
      openSettings();
      return;
    }
    cancelRequest();
    const controller = new AbortController();
    const watchdog = createWatchdog(controller);
    const model = currentModel();
    const first = !question;
    const target = first ? dom.body : addQuestion(question);
    if (first) {
      dom.title.textContent = '';
    }
    showNote('');
    dom.retry.hidden = true;
    setBusy(true, controller);
    showHint(HINT_BUSY);
    target.classList.add('is-streaming');
    let answered = false;
    try {
      const final = await requestAnswer({ key, model, question, controller, watchdog, onText: (text) => showText(target, text, first) });
      finish(final, model, question);
      answered = Boolean(final.text);
    } catch (error) {
      if (!controller.signal.aborted || watchdog.stalled()) {
        showNote(ui.errorMessage(error));
      }
    } finally {
      watchdog.stop();
      const current = state.request === controller;
      // 第一次辨識的文字區塊會被下一次請求沿用，只有這次還是最新的請求時才收掉游標
      if (current || !first) {
        target.classList.remove('is-streaming');
      }
      if (current) {
        settle(first, answered);
      }
    }
  }

  function shoot() {
    if (state.busy) {
      return;
    }
    if (!currentKey()) {
      openSettings();
      return;
    }
    if (source.kind() !== 'camera') {
      startCamera();
      return;
    }
    if (!source.isReady()) {
      return;
    }
    const { width, height } = source.size();
    freeze(capture(dom.video, width, height));
    ask('');
  }

  async function usePhoto(file) {
    if (state.busy) {
      return;
    }
    const check = media.validateImageFile(file);
    if (!check.ok) {
      ui.toast(check.message, 'error');
      return;
    }
    try {
      const image = await ui.loadImage(file);
      freeze(capture(image, image.naturalWidth, image.naturalHeight));
      ask('');
    } catch (error) {
      ui.toast(ui.errorMessage(error), 'error');
    }
  }

  function flipCamera() {
    if (state.busy) {
      return;
    }
    setState({ facing: state.facing === 'environment' ? 'user' : 'environment' });
    startCamera({ flip: true });
  }

  function fillModels() {
    dom.modelSelect.replaceChildren(...cloud.MODELS.map((m) => ui.el('option', { text: `${m.name}（${m.note}）`, attrs: { value: m.id } })));
  }

  function openSettings() {
    const key = currentKey();
    const stored = Boolean(readStored(KEY_STORAGE));
    dom.keyInput.value = '';
    dom.keyInput.placeholder = key ? '已經設定好了，要換金鑰才需要重貼' : 'sk-ant-…';
    // 之前選了「不要存在這台裝置」就維持那個選擇
    dom.remember.checked = stored || !key;
    dom.modelSelect.value = currentModel();
    dom.settingsError.textContent = '';
    dom.forgetKey.hidden = !key;
    dom.settings.hidden = false;
    dom.stage.inert = true;
    (key ? dom.modelSelect : dom.keyInput).focus({ preventScroll: true });
  }

  function closeSettings() {
    dom.settings.hidden = true;
    dom.stage.inert = false;
    dom.keyInput.value = '';
    if (!currentKey()) {
      showHint(HINT_NO_KEY, 'error');
    }
  }

  /** 金鑰欄留空代表沿用目前的金鑰；取消「記住」就只留在這次開頁的記憶體裡。 */
  function saveKey() {
    const key = dom.keyInput.value.trim() || currentKey();
    const check = cloud.checkKey(key);
    if (!check.ok) {
      dom.settingsError.textContent = check.message;
      return false;
    }
    const remember = dom.remember.checked;
    const stored = writeStored(KEY_STORAGE, remember ? key : '');
    setState({ memoryKey: key });
    if (remember && !stored) {
      ui.toast('這個瀏覽器不讓網頁儲存資料，金鑰只會保留到你關掉這一頁', 'warn');
    }
    return true;
  }

  function saveSettings() {
    if (!saveKey()) {
      return;
    }
    writeStored(MODEL_STORAGE, dom.modelSelect.value);
    closeSettings();
    if (state.image && !state.answer && !state.busy) {
      ask('');
    } else if (source.kind() !== 'camera' && !state.image) {
      startCamera();
    }
  }

  function forgetKey() {
    writeStored(KEY_STORAGE, '');
    setState({ memoryKey: '' });
    ui.toast('已刪除這台裝置上的金鑰', 'success');
    openSettings();
  }

  /** 螢幕鍵盤跳出來時，把結果卡和設定往上推，輸入框才不會被蓋住。 */
  function trackKeyboard() {
    const viewport = root.visualViewport;
    if (!viewport) {
      return;
    }
    const update = () => {
      const covered = `${Math.max(0, Math.round(root.innerHeight - viewport.height - viewport.offsetTop))}px`;
      dom.stage.style.setProperty('--keyboard', covered);
      dom.settings.style.setProperty('--keyboard', covered);
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
  }

  function bindSheet() {
    dom.resume.addEventListener('click', resume);
    dom.retry.addEventListener('click', () => ask(''));
    dom.askForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const question = dom.askInput.value.trim();
      if (question && state.image && !state.busy) {
        dom.askInput.value = '';
        ask(question);
      }
    });
  }

  function bindSettings() {
    ui.$('#open-settings').addEventListener('click', openSettings);
    ui.$('#close-settings').addEventListener('click', closeSettings);
    dom.forgetKey.addEventListener('click', forgetKey);
    dom.settingsForm.addEventListener('submit', (event) => {
      event.preventDefault();
      saveSettings();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !dom.settings.hidden) {
        closeSettings();
      }
    });
  }

  function bindEvents() {
    dom.shutter.addEventListener('click', shoot);
    dom.flip.addEventListener('click', flipCamera);
    dom.fileInput.addEventListener('change', () => {
      const file = dom.fileInput.files && dom.fileInput.files[0];
      dom.fileInput.value = '';
      if (file) {
        usePhoto(file);
      }
    });
    bindSheet();
    bindSettings();
    root.addEventListener('pagehide', () => {
      cancelRequest();
      source.stop();
    });
    // 從上一頁「返回」時，瀏覽器可能直接拿出離開前的頁面，鏡頭已經關了：重新開啟
    root.addEventListener('pageshow', (event) => {
      if (event.persisted && currentKey() && !state.image) {
        startCamera();
      }
      refreshControls();
    });
  }

  fillModels();
  bindEvents();
  trackKeyboard();
  refreshControls();
  if (currentKey()) {
    startCamera();
  } else {
    showHint(HINT_NO_KEY);
    openSettings();
  }
})(self);
