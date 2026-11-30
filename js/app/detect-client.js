/**
 * 主執行緒這一側：建立物件偵測專用的背景執行緒（detect-worker.js），把影像交給它、收回結果。
 * models.js 在手機、平板上用它載入 D-FINE；回傳的物件和 models.js 的 create() 一樣可以放進模型快取。
 */
(function (root) {
  'use strict';

  const WORKER_URL = 'js/app/detect-worker.js';
  /** 一次偵測最多等多久：背景執行緒被系統默默停掉時不會有任何事件，只能靠逾時發現（最大的 D-FINE-X 在手機 CPU 上約 15～20 秒）。 */
  const RUN_TIMEOUT_MS = 45000;
  /** 模型已經釋放（例如攝影機開著時換了模型）：不是錯誤，主迴圈下一格會用新的模型。 */
  const MODEL_RELEASED = 'MODEL_RELEASED';
  let frameCanvas = null;

  /**
   * 把影像直接畫成模型要的大小（拉伸到剛好填滿，和 D-FINE 訓練時的前處理一樣）：
   * 讀出來的資料比 1280×720 的原圖少很多，主執行緒的負擔變小，攝影機畫面比較順。
   * @param {CanvasImageSource} source
   * @param {{ width: number, height: number }} sourceSize 影像原本的寬高
   * @param {{ readBack: boolean, size: { width: number, height: number } }} options size：這次交給模型的寬高
   *   （見 js/core/pacing.js 的 inputSize）；readBack：之後要從畫布讀像素（在主執行緒推論時）；
   *   交給背景執行緒時只做 createImageBitmap，畫布留在顯示卡上比較快
   * @returns {HTMLCanvasElement}
   */
  function modelFrame(source, sourceSize, { readBack, size }) {
    if (!frameCanvas) {
      frameCanvas = document.createElement('canvas');
    }
    if (frameCanvas.width !== size.width || frameCanvas.height !== size.height) {
      frameCanvas.width = size.width;
      frameCanvas.height = size.height;
    }
    const context = frameCanvas.getContext('2d', { willReadFrequently: readBack });
    context.drawImage(source, 0, 0, sourceSize.width, sourceSize.height, 0, 0, size.width, size.height);
    return frameCanvas;
  }

  /**
   * @param {{
   *   spec: object,
   *   device: 'webgpu'|'wasm',
   *   urls: { library: string, wasmPaths: { mjs: string, wasm: string } },
   *   ortVersion: string,
   *   warmSize: { width: number, height: number },
   *   onProgress: (percent: number) => void,
   *   onDead: () => void,
   * }} options warmSize：攝影機一開始會用的輸入大小，執行緒用它暖機；device 是想要用的裝置；顯示卡不能用時執行緒會自己改用 CPU。urls 是 models.js 依 SRI 驗證過的 blob 網址；
   *   onDead：準備好之後執行緒出錯或沒有回應、已經結束掉，models.js 要把它從快取拿掉，下次重新建立
   * @returns {Promise<{ worker: true, run: (bitmap: ImageBitmap) => Promise<{ logits: Float32Array, boxes: Float32Array, dims: number[] }>,
   *   id2label: Object<string, string>, device: 'webgpu'|'wasm', dispose: () => Promise<void> }>}
   */
  async function create({ spec, device, urls, ortVersion, siteModelPath = '', warmSize, onProgress, onDead }) {
    const worker = new Worker(WORKER_URL, { type: 'module' });
    const pending = new Map();
    let nextId = 1;
    let alive = true;
    let isReady = false;
    let settle = { resolve: () => {}, reject: () => {} };
    const ready = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    const failAll = (error) => {
      settle.reject(error);
      pending.forEach((job) => job.reject(error));
      pending.clear();
    };

    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        onProgress(data.percent);
        return;
      }
      if (data.type === 'ready') {
        settle.resolve(data);
        return;
      }
      const job = pending.get(data.id);
      if (!job) {
        // 還沒準備好就失敗（例如模型下載失敗）
        settle.reject(new Error(data.message || '物件偵測的背景執行緒回傳了無法辨識的訊息'));
        return;
      }
      pending.delete(data.id);
      if (data.type === 'result') {
        job.resolve(data);
      } else {
        job.reject(new Error(data.message));
      }
    };
    /** 準備好之後出錯或沒有回應：結束執行緒、讓等待中的偵測失敗，並通知 models.js 下次重新建立。 */
    const die = (error) => {
      if (!alive) {
        return;
      }
      alive = false;
      failAll(error);
      worker.terminate();
      // 準備好之前出錯時 models.js 會改用主執行緒載入，不用通知
      if (isReady) {
        onDead();
      }
    };
    worker.onerror = (event) => die(new Error(`物件偵測的背景執行緒發生錯誤${event && event.message ? `：${event.message}` : ''}`));
    worker.onmessageerror = () => die(new Error('物件偵測的背景執行緒回傳的資料無法讀取'));

    worker.postMessage({
      type: 'init',
      libraryUrl: urls.library,
      wasmPaths: urls.wasmPaths,
      ortVersion,
      repo: spec.repo,
      revision: spec.revision,
      siteModelPath,
      dtype: spec.dtype,
      device,
      warmSize,
    });
    let info;
    try {
      info = await ready;
    } catch (error) {
      alive = false;
      worker.terminate();
      throw error;
    }
    isReady = true;

    /** @param {ImageBitmap} bitmap 寬高就是這次的輸入大小；所有權轉移給執行緒 */
    function run(bitmap) {
      if (!alive) {
        bitmap.close();
        const released = new Error('模型已釋放');
        released.code = MODEL_RELEASED;
        return Promise.reject(released);
      }
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => die(new Error('物件偵測的背景執行緒沒有回應（可能被系統停掉了）；已重新準備，請再試一次')),
          RUN_TIMEOUT_MS,
        );
        const settleJob = (finish) => (value) => {
          clearTimeout(timer);
          finish(value);
        };
        pending.set(id, { resolve: settleJob(resolve), reject: settleJob(reject) });
        worker.postMessage({ type: 'detect', id, bitmap }, [bitmap]);
      });
    }

    async function dispose() {
      if (!alive) {
        return;
      }
      alive = false;
      const released = new Error('模型已釋放');
      released.code = MODEL_RELEASED;
      failAll(released);
      worker.terminate(); // 整個執行緒結束，模型用的記憶體一次還給系統
    }

    return { worker: true, run, id2label: info.id2label, device: info.device, dispose };
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { detectClient: Object.freeze({ create, modelFrame, isReleasedError: (error) => Boolean(error) && error.code === MODEL_RELEASED }) });
})(self);
