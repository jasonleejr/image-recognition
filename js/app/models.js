/**
 * AI 模型管理：全部改用 Transformers.js（ONNX Runtime Web）在瀏覽器內執行。
 *
 *  - 從 CDN 下載的三個程式檔（函式庫本體、ONNX Runtime 的 .mjs 與 .wasm）第一次需要時才下載，
 *    一律用 fetch(…, { integrity }) 檢查 catalog.RUNTIME 記錄的 SHA-384，通過後轉成 blob 網址才執行。
 *    函式庫自己的背景 Worker 與多執行緒 Worker 都從這些 blob 網址建立，所以不會再向 CDN 抓一份沒驗證過的。
 *  - 模型檔固定在 catalog 記錄的 commit（revision），Hugging Face 上之後重新匯出也不會在背後換檔。
 *  - 每個模型各自決定用顯示卡或 CPU（catalog.deviceFor）：顯示卡不支援 shader-f16 時，只有需要
 *    半精度的模型（目前只有 OWLv2 的 fp16）改用 CPU，其他模型照樣用顯示卡。
 *  - 整台電腦都沒有 WebGPU 時，CPU 模式在 http(s) 下開啟 ONNX Runtime 的 proxy：模型建立與推論都在背景 Worker 執行，
 *    就算一張影像要算好幾分鐘，畫面、按鈕與分頁也不會卡住。直接開 index.html（file://）時 Worker 起不來，
 *    只能在主執行緒執行，確認框與狀態列會照實說明並建議改用 start.bat。
 *    執行緒數由 ONNX Runtime 決定：頁面有 cross-origin isolation（start.bat 會送出 COOP / COEP 標頭）時最多 4 個，否則只有 1 個。
 *  - 超過 catalog.CONSENT_LIMIT_MB 的模型，使用者按下「下載」之前不會下載。
 *  - iPhone／iPad 只有物件偵測的手機版 D-FINE-S 能用顯示卡，其他模型一律用 CPU
 *    （iOS 給分頁的記憶體少，用顯示卡跑較大的 fp32 模型會讓分頁被系統關掉重開）。
 *  - 手機等資源有限的裝置啟用「上次跳掉」保護（crashguard）：載入與辨識前先記一筆，分頁被系統關掉後
 *    下次開頁就改用 CPU，在 CPU 上也被關掉的話之後每次下載前先問。
 *  - 載入新模型「之前」先依 catalog.evictionPlan 釋放舊模型：最多留 2 個（手機 1 個）；CPU（WASM）模式下
 *    所有模型共用最多 4 GB 的記憶體，大型模型一次只留一個。
 *    被釋放的模型仍在瀏覽器快取裡，下次切回來只需重新載入，不必重新下載。
 */
(function (root) {
  'use strict';

  const { catalog, detr, labels, pacing, pixels, prompts, zeroshot } = root.VisionCore;

  const { RUNTIME } = catalog;
  const CONSENT_REQUIRED = 'CONSENT_REQUIRED';
  /** SigLIP 2 訓練時文字固定補到 64 個 token（Hugging Face SigLIP2 文件）。 */
  const SIGLIP_TEXT_TOKENS = 64;
  /** 測試背景 Worker 能否啟動時最多等多久（毫秒）。 */
  const WORKER_PROBE_MS = 3000;
  /** 重新整理會清空自訂類別、樣本與辨識紀錄，所以先提醒匯出；頁面離開前另有 beforeunload 確認。 */
  const OUT_OF_MEMORY_HINT =
    '瀏覽器的模型記憶體不夠：先前用過的大型模型把記憶體切得太零碎。最簡單的做法是改用輕量版。' +
    '若一定要用這個模型：先在「05 自訂辨識」按「匯出模型」、在辨識紀錄按「匯出 CSV」（重新整理會清空它們），' +
    '再按 F5 重新整理並直接切到這個分頁。模型已在瀏覽器快取裡，不會重新下載。';
  const WORKER_FAILED_HINT =
    '背景執行環境沒有啟動成功。請按 F5 重新整理頁面，系統會改在前景執行（計算時畫面會停住），或改用輕量版。';
  /** 這個分頁曾經啟動背景 Worker 失敗（sessionStorage，只影響這個分頁）。 */
  const FOREGROUND_KEY = 'vision.cpu-foreground';
  const GPU_FALLBACK_TOO_SLOW =
    '顯示卡無法執行這個模型。改用 CPU 的話，這個頁面已經以顯示卡模式啟動，運算只能在主執行緒進行，' +
    '大型模型會讓畫面停住好幾分鐘，所以沒有自動改用。請改用輕量版。';

  // 這台裝置的狀況與「上次跳掉」保護在 device-guard.js（開頁時判斷一次）
  const {
    constrained: constrainedDevice,
    appleMobile: appleMobileDevice,
    safety,
    guarded,
    markIdle,
    lastCrashMessage,
  } = root.VisionApp.deviceGuard;
  /**
   * 主執行緒的 ONNX Runtime 不用顯示卡：iPhone／iPad（這樣才能開背景執行，其他模式在 CPU 上算時畫面不會停住；
   * ONNX Runtime 的背景執行只支援 CPU），或上次在顯示卡上被系統關掉過。
   */
  const cpuOnly = appleMobileDevice || safety.forceCpu;

  /**
   * 物件偵測在專用的背景執行緒（detect-worker.js）裡執行，在那裡可以用顯示卡，主執行緒只負責畫攝影機畫面。
   * 原本只有手機、平板這樣做；2026-12-01 實測電腦（i7-8650U 內顯，D-FINE-M，輸入 384）在主執行緒辨識時，
   * 主執行緒有 25% 的時間被佔住，攝影機畫面只剩每秒 18 格、最久卡 143 毫秒，所以電腦也改成在背景執行緒辨識。
   * 需要 module Worker、OffscreenCanvas 與 createImageBitmap；直接開 index.html 時不能用。
   */
  const detectWorkerReady =
    typeof root.Worker === 'function' &&
    typeof root.OffscreenCanvas === 'function' &&
    typeof root.createImageBitmap === 'function' &&
    Boolean(root.location) &&
    root.location.protocol !== 'file:';
  /** 背景執行緒可以試著用顯示卡：瀏覽器有 WebGPU，而且沒有在顯示卡上被系統關掉過（實際能不能用由執行緒自己確認）。 */
  const workerGpuAllowed = Boolean(navigator.gpu) && !safety.forceCpu;

  /**
   * 這台裝置的情況，開頁時判斷一次（model-picker、main、hero 共用）：
   *  - constrained：手機、平板或記憶體 4 GB 以下 → 預設手機版或輕量版、一次只留一個模型、啟用「上次跳掉」保護。
   *  - appleMobile：iPhone、iPad → 只有給顯示卡用的手機版（D-FINE-S）能用顯示卡（在背景執行緒裡），其他模型一律用 CPU。
   *  - mobileGpu：這台資源有限的裝置的物件偵測可以用顯示卡（iPhone／iPad 還要背景執行緒能用）
   *    → 預設認得 365 類的 D-FINE-S，否則預設計算量最小的 D-FINE-N。
   */
  const deviceProfile = Object.freeze({
    constrained: constrainedDevice,
    appleMobile: appleMobileDevice,
    mobileGpu: constrainedDevice && workerGpuAllowed && (detectWorkerReady || !appleMobileDevice),
  });

  /** @param {object} spec @returns {boolean} 這個模型在專用的背景執行緒裡執行 */
  function usesDetectWorker(spec) {
    return detectWorkerReady && catalog.findCapability(spec.capability).task === 'detr';
  }

  /** 這個模型在這台裝置上用哪個裝置（iPhone／iPad 另有限制，見 catalog.deviceFor）。 */
  function deviceForSpec(spec, gpu) {
    const effectiveGpu = usesDetectWorker(spec) ? (workerGpuAllowed ? 'webgpu' : 'none') : gpu;
    return catalog.deviceFor(spec, effectiveGpu, { appleMobile: deviceProfile.appleMobile });
  }

  /** 攝影機畫面最常見的長寬比（寬 ÷ 高）：手機直拿、橫拿或電腦的攝影機。暖機時還沒有畫面，先用它猜。 */
  const PORTRAIT_ASPECT = 9 / 16;
  const LANDSCAPE_ASPECT = 16 / 9;

  const cache = new Map();
  const approved = new Set();
  let resident = [];
  let libraryPromise = null;
  let gpuPromise = null;
  let progressListener = () => {};
  /** library() 驗證過的程式檔 blob 網址，給物件偵測的背景執行緒用。 */
  let verifiedUrls = null;
  /** 偵測完成前先假設顯示卡支援 shader-f16（Windows 上的 Chrome / Edge 多半如此），只用於顯示下載量。 */
  let knownGpu = cpuOnly ? 'none' : 'webgpu-f16';

  class ConsentRequiredError extends Error {
    /** @param {object} spec @param {string} device */
    constructor(spec, device) {
      super(`「${spec.name}」需要下載約 ${catalog.formatSize(catalog.downloadMB(spec, device))}`);
      this.code = CONSENT_REQUIRED;
      this.spec = spec;
      this.device = device;
    }
  }

  function isConsentError(error) {
    return Boolean(error && error.code === CONSENT_REQUIRED);
  }

  function errorDetail(error) {
    return error instanceof Error && error.message ? `（${error.message}）` : '';
  }

  /**
   * 下載 CDN 上的程式檔，瀏覽器依 integrity 檢查 SHA-384；內容不符時 fetch 直接失敗，檔案不會被執行。
   * @param {{ name: string, url: string, integrity: string, type: string }} asset catalog.RUNTIME 的一項
   * @returns {Promise<string>} 驗證過的內容的 blob 網址
   */
  async function verifiedBlobUrl(asset) {
    let response;
    try {
      response = await fetch(asset.url, { integrity: asset.integrity, credentials: 'omit' });
    } catch (error) {
      throw new Error(`${asset.name} 下載失敗，或內容與記錄的 SRI 雜湊不符，已停止載入${errorDetail(error)}`);
    }
    if (!response.ok) {
      throw new Error(`${asset.name} 下載失敗（HTTP ${response.status}）`);
    }
    return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: asset.type }));
  }

  /**
   * 載入函式庫，並在建立任何模型「之前」把 ONNX Runtime 的 .mjs / .wasm 換成驗證過的 blob 網址。
   *  - Transformers.js 看到 blob 網址就不會自己再去 CDN 抓（它的 ensureWasmLoaded 會略過 blob）。
   *  - 函式庫本體也從 blob 網址 import：ONNX Runtime 的背景 Worker 用的是函式庫自己的網址，
   *    這樣 Worker 載入的就是同一份驗證過的內容；多執行緒的 Worker 則用 .mjs 的 blob 網址。
   */
  function library() {
    if (!libraryPromise) {
      let libraryUrl = '';
      libraryPromise = verifiedBlobUrl(RUNTIME.library)
        .then((url) => {
          libraryUrl = url;
          return import(url);
        })
        .then(async (hf) => {
          const wasm = hf.env.backends.onnx.wasm;
          const version = hf.env.backends.onnx.versions && hf.env.backends.onnx.versions.web;
          if (version !== RUNTIME.ortVersion) {
            throw new Error(`ONNX Runtime 版本不符（${version}），請重新整理頁面`);
          }
          const [mjs, binary] = await Promise.all([verifiedBlobUrl(RUNTIME.ortFactory), verifiedBlobUrl(RUNTIME.ortWasm)]);
          wasm.wasmPaths = { mjs, wasm: binary };
          // 物件偵測的背景執行緒（detect-worker.js）用同一份驗證過的內容
          verifiedUrls = Object.freeze({ library: libraryUrl, wasmPaths: Object.freeze({ mjs, wasm: binary }) });
          hf.env.allowLocalModels = false;
          hf.env.useBrowserCache = true;
          return hf;
        })
        .catch((error) => {
          libraryPromise = null;
          throw new Error(`AI 函式庫載入失敗，請確認網路連線後重新整理頁面${errorDetail(error)}`);
        });
    }
    return libraryPromise;
  }

  /** @returns {Promise<'none'|'webgpu'|'webgpu-f16'>} 顯示卡能力；模型各自用 catalog.deviceFor 決定裝置 */
  async function probeGpu() {
    if (cpuOnly || !root.navigator || !root.navigator.gpu) {
      return 'none';
    }
    try {
      const adapter = await root.navigator.gpu.requestAdapter();
      if (!adapter) {
        return 'none';
      }
      return adapter.features.has('shader-f16') ? 'webgpu-f16' : 'webgpu';
    } catch (error) {
      return 'none';
    }
  }

  /**
   * ONNX Runtime 的背景 Worker 是從 blob 網址建立的 module worker。
   * 實測（headless Edge 158）：直接開 index.html（file://）時這個 Worker 起不來
   * （「Refused to cross-origin redirects of the top-level worker script」），開了 proxy 反而整個 CPU 模式失敗，
   * 所以 file:// 一律不開；http(s) 下先試著建立一個最小的 blob module worker，成功才開。
   * @returns {Promise<boolean>}
   */
  function canStartBlobWorker() {
    const usable =
      typeof root.Worker === 'function' && typeof root.Blob === 'function' && root.location && root.location.protocol !== 'file:';
    if (!usable) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let worker = null;
      let url = '';
      const finish = (ok) => {
        clearTimeout(timer);
        if (worker) {
          worker.terminate();
        }
        if (url) {
          URL.revokeObjectURL(url);
        }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), WORKER_PROBE_MS);
      try {
        url = URL.createObjectURL(new Blob(['postMessage(1);'], { type: 'text/javascript' }));
        worker = new Worker(url, { type: 'module' });
        worker.onmessage = () => finish(true);
        worker.onerror = () => finish(false);
      } catch (error) {
        finish(false);
      }
    });
  }

  /**
   * 必須在建立第一個模型之前決定：ONNX Runtime 初始化後就不能再切換 proxy。
   * Transformers.js 預設 proxy = false（它的註解也寫了：不開的話 WASM 運算會讓畫面卡住）。
   */
  async function configureRuntime(hf, gpu) {
    // 只有整台電腦都沒有 WebGPU 時才開 proxy（ONNX Runtime 的 proxy 只支援 CPU 執行）
    if (gpu === 'none' && !prefersForeground() && (await canStartBlobWorker())) {
      hf.env.backends.onnx.wasm.proxy = true;
    }
  }

  /** @returns {Promise<'none'|'webgpu'|'webgpu-f16'>} */
  function initBackend() {
    if (!gpuPromise) {
      gpuPromise = library()
        .then(async (hf) => {
          const gpu = await probeGpu();
          await configureRuntime(hf, gpu);
          return gpu;
        })
        .then((gpu) => {
          knownGpu = gpu;
          return gpu;
        })
        .catch((error) => {
          gpuPromise = null;
          throw error;
        });
    }
    return gpuPromise;
  }

  /** @param {object} spec @returns {'webgpu'|'wasm'} 這個模型在這台電腦上會用的裝置（偵測完成前是預估） */
  function knownDevice(spec) {
    return deviceForSpec(spec, knownGpu);
  }

  /** @param {(info: { key: string, name: string, percent: number }) => void} listener */
  function onProgress(listener) {
    progressListener = typeof listener === 'function' ? listener : () => {};
  }

  /** 一般模型回報整體進度（progress_total）；直接執行的單一 ONNX 檔只有逐檔進度（progress）。 */
  function progressCallback(spec) {
    const status = spec.raw ? 'progress' : 'progress_total';
    return (info) => {
      if (info && info.status === status && Number.isFinite(info.progress)) {
        progressListener({ key: spec.key, name: spec.name, percent: info.progress });
      }
    };
  }

  function approve(key) {
    approved.add(catalog.findModel(key).key);
  }

  /**
   * 沒有 Transformers.js 設定檔的模型（目前是 EVA-02-L）：直接載入 ONNX 檔，前後處理自己做。
   * 版本固定在 spec.revision；類別名稱取自 spec.raw.labelsFrom 的 config.json（同樣固定 commit）。
   */
  async function createRaw(hf, spec, options) {
    const { raw } = spec;
    const [config, model] = await Promise.all([
      hf.AutoConfig.from_pretrained(raw.labelsFrom, { revision: raw.labelsRevision }),
      hf.PreTrainedModel.from_pretrained(spec.repo, {
        ...options,
        subfolder: '',
        model_file_name: raw.file,
        config: { model_type: 'custom' },
      }),
    ]);
    if (!config.id2label) {
      throw new Error('找不到 ImageNet 類別名稱');
    }
    return { model, raw, id2label: config.id2label, dispose: () => model.dispose() };
  }

  /** 這個網站自己的模型資料夾（models/）的完整網址；背景執行緒也用這個網址。 */
  function siteModelPath() {
    return new URL('models/', root.location.href).href;
  }

  /**
   * 放在這個網站 models/ 資料夾裡的模型（自己訓練的，catalog 的 local: true）：用 Transformers.js 的本機模型功能
   * 從同一個網站下載，不經過 Hugging Face。只在建立這個模型的期間打開 allowLocalModels，
   * 其他模型照舊只從 Hugging Face 固定的 commit 下載。
   */
  async function fromSite(hf, spec, options) {
    const { env } = hf;
    const previous = { allow: env.allowLocalModels, path: env.localModelPath };
    env.allowLocalModels = true;
    env.localModelPath = siteModelPath();
    try {
      return await hf.AutoModelForObjectDetection.from_pretrained(spec.repo, { ...options, local_files_only: true });
    } finally {
      env.allowLocalModels = previous.allow;
      env.localModelPath = previous.path;
    }
  }

  /**
   * 依模型類型建立可執行物件；processor 與 model 分開載入的，自己做前後處理。
   * 每個檔案（模型、processor、tokenizer）都固定在 spec.revision 這個 commit。
   */
  async function create(hf, spec, device) {
    const pinned = { revision: spec.revision };
    const options = { ...pinned, dtype: catalog.dtypeFor(spec, device), device, progress_callback: progressCallback(spec) };
    if (spec.raw) {
      return createRaw(hf, spec, options);
    }
    const task = catalog.findCapability(spec.capability).task;
    if (task === 'detr') {
      // 不載入函式庫的前處理：它固定把影像縮成 640，這裡要能用比較小的輸入（detect() 自己轉成模型要的格式）
      const model = spec.local
        ? await fromSite(hf, spec, options)
        : await hf.AutoModelForObjectDetection.from_pretrained(spec.repo, options);
      return { model, dispose: () => model.dispose() };
    }
    if (task === 'embedding') {
      const [processor, model] = await Promise.all([
        hf.AutoProcessor.from_pretrained(spec.repo, pinned),
        hf.AutoModel.from_pretrained(spec.repo, options),
      ]);
      return { processor, model, dispose: () => model.dispose() };
    }
    if (task === 'zero-shot') {
      // 影像與文字兩個模型分開載入（合併版的權重是單一個超過 2 GB 的檔案，瀏覽器處理不了），
      // 而且依序建立：兩個同時建立時，瀏覽器實測記憶體不足（std::bad_alloc）
      const [tokenizer, processor] = await Promise.all([
        hf.AutoTokenizer.from_pretrained(spec.repo, pinned),
        hf.AutoProcessor.from_pretrained(spec.repo, pinned),
      ]);
      const textModel = await hf.SiglipTextModel.from_pretrained(spec.repo, { ...options, dtype: catalog.textDtypeFor(spec, device) });
      let visionModel;
      try {
        visionModel = await hf.SiglipVisionModel.from_pretrained(spec.repo, options);
      } catch (error) {
        await textModel.dispose();
        throw error;
      }
      const dispose = () => Promise.all([textModel.dispose(), visionModel.dispose()]);
      return { tokenizer, processor, textModel, visionModel, dispose };
    }
    const pipelineTask = {
      'open-vocab': 'zero-shot-object-detection',
      'image-classification': 'image-classification',
    }[task];
    const runner = await hf.pipeline(pipelineTask, spec.repo, options);
    return { runner, dispose: () => runner.dispose() };
  }

  /** 記憶體不足時換成看得懂、知道下一步怎麼做的訊息；其他錯誤加上前綴。 */
  function loadFailure(prefix, error) {
    return new Error(pixels.isOutOfMemory(error) ? OUT_OF_MEMORY_HINT : `${prefix}${errorDetail(error)}`);
  }

  function rememberForeground() {
    try {
      root.sessionStorage.setItem(FOREGROUND_KEY, '1');
    } catch (error) {
      // 無法儲存（例如隱私模式）時，重新整理後會再試一次背景執行，失敗會再看到同一個提示
    }
  }

  function prefersForeground() {
    try {
      return root.sessionStorage.getItem(FOREGROUND_KEY) === '1';
    } catch (error) {
      return false;
    }
  }

  /**
   * CPU 模式的錯誤。背景 Worker 起不來時 ONNX Runtime 在這個頁面就不能再初始化，
   * 所以記下「這個分頁改用前景執行」，請使用者重新整理（第一個模型在開頁時就載入，這時還沒有資料會遺失）。
   */
  function cpuFailure(hf, error) {
    if (hf.env.backends.onnx.wasm.proxy && pixels.isWorkerStartFailure(error)) {
      rememberForeground();
      return new Error(`${WORKER_FAILED_HINT}${errorDetail(error)}`);
    }
    return loadFailure('模型下載或初始化失敗，請確認網路連線後再試一次', error);
  }

  /**
   * 先試 WebGPU；若這台電腦的顯示卡不支援某些運算，改用 CPU 再試一次。
   * 這時 ONNX Runtime 已在主執行緒初始化、無法再開 proxy，所以只有小模型會自動改用 CPU；
   * 大型模型（catalog.isSlowOnCpu）在主執行緒會讓畫面停住數分鐘，改為請使用者換輕量版。
   */
  async function createWithFallback(spec, device) {
    const hf = await library();
    if (usesDetectWorker(spec)) {
      try {
        const created = await root.VisionApp.detectClient.create({
          spec,
          device,
          urls: verifiedUrls,
          ortVersion: RUNTIME.ortVersion,
          siteModelPath: spec.local ? siteModelPath() : '',
          // 用攝影機一開始會用的輸入大小暖機，打開攝影機時第一張就能馬上出結果
          // （畫面的比例先照螢幕現在是直的還是橫的猜；猜錯只是第一張慢一點）
          warmSize: pacing.inputSize(
            pacing.initialSide({ constrained: deviceProfile.constrained, device }),
            root.innerHeight > root.innerWidth ? PORTRAIT_ASPECT : LANDSCAPE_ASPECT,
          ),
          onProgress: (percent) => progressListener({ key: spec.key, name: spec.name, percent }),
          // 背景執行緒出錯或被系統停掉：從快取拿掉，下次辨識時重新建立
          onDead: () => forget(spec.key),
        });
        return await keepWorkerOrUseMainGpu(created, spec);
      } catch (workerError) {
        // 背景執行緒起不來或模型建立失敗：改回主執行緒（iPhone 上主執行緒是 CPU 背景執行，畫面一樣不會停住），
        // 原因記在 fallbackReason，狀態列會註明
        const fallbackDevice = catalog.deviceFor(spec, knownGpu, { appleMobile: deviceProfile.appleMobile });
        try {
          const created = await create(hf, spec, fallbackDevice);
          return { ...created, device: fallbackDevice, fallbackReason: errorDetail(workerError) || '原因不明' };
        } catch (error) {
          throw loadFailure('模型初始化失敗', error);
        }
      }
    }
    try {
      return { ...(await create(hf, spec, device)), device };
    } catch (gpuError) {
      if (device !== 'webgpu') {
        throw cpuFailure(hf, gpuError);
      }
      if (catalog.isSlowOnCpu(spec, 'wasm')) {
        throw new Error(`${GPU_FALLBACK_TOO_SLOW}${errorDetail(gpuError)}`);
      }
      try {
        return { ...(await create(hf, spec, 'wasm')), device: 'wasm' };
      } catch (cpuError) {
        throw loadFailure('模型初始化失敗', cpuError);
      }
    }
  }

  /**
   * 電腦上，有些瀏覽器只在主執行緒提供顯示卡：背景執行緒只能用 CPU、主執行緒卻有顯示卡時，
   * 改回原本的做法（主執行緒用顯示卡），不讓電腦因為改用背景執行緒反而變成 CPU、變慢。
   * 手機、平板維持背景執行緒（那裡畫面不卡比較重要，原本就是這樣）。
   */
  async function keepWorkerOrUseMainGpu(created, spec) {
    if (deviceProfile.constrained || created.device !== 'wasm') {
      return created;
    }
    const mainDevice = catalog.deviceFor(spec, await initBackend(), { appleMobile: deviceProfile.appleMobile });
    if (mainDevice !== 'webgpu') {
      return created;
    }
    await created.dispose();
    const hf = await library();
    return { ...(await create(hf, spec, mainDevice)), device: mainDevice };
  }

  /** 背景執行緒已經不能用：從快取與「留在記憶體」的清單拿掉，下次需要時重新建立。 */
  function forget(key) {
    cache.delete(key);
    resident = resident.filter((k) => k !== key);
  }

  /** @param {unknown} error @returns {boolean} 只是模型被釋放（例如換了模型），不是真的出錯 */
  function isReleasedError(error) {
    return root.VisionApp.detectClient.isReleasedError(error);
  }

  /** 標記為最近使用（放到最前面）。 */
  function touch(key) {
    resident = [key, ...resident.filter((k) => k !== key)];
  }

  /** 載入 key 之前，先釋放放不下的模型，並等釋放完成，記憶體才騰得出來。 */
  async function evictFor(key, gpu) {
    const deviceOfKey = (k) => deviceForSpec(catalog.findModel(k), gpu);
    const limit = deviceProfile.constrained ? catalog.CONSTRAINED_MAX_RESIDENT : catalog.MAX_RESIDENT;
    const { keep, evict } = catalog.evictionPlan(resident, key, deviceOfKey, limit);
    resident = keep.filter((k) => k !== key);
    await Promise.all(
      evict.map(async (oldKey) => {
        const entry = cache.get(oldKey);
        cache.delete(oldKey);
        if (!entry) {
          return;
        }
        try {
          await (await entry).dispose();
        } catch (error) {
          // 載入失敗或已釋放的模型沒有東西要清，忽略即可
        }
      }),
    );
  }

  /**
   * 取得已載入的模型；需要使用者同意但尚未同意時丟出 ConsentRequiredError。
   * @param {string} key catalog 裡的模型代號
   */
  async function load(key) {
    const spec = catalog.findModel(key);
    const gpu = await initBackend();
    const device = deviceForSpec(spec, gpu);
    if (!cache.has(key)) {
      // 上次在 CPU 上也被系統關掉過（safety.askFirst）：連小模型也先問，讓使用者有機會先關掉其他分頁
      if ((catalog.needsConsent(spec, device) || safety.askFirst) && !approved.has(key)) {
        throw new ConsentRequiredError(spec, device);
      }
      // 先放進 cache（同一個模型不會被重複建立），再「先釋放、後建立」
      const promise = evictFor(key, gpu)
        .then(() => guarded({ kind: 'load', model: spec.name, device }, () => createWithFallback(spec, device)))
        .catch((error) => {
          cache.delete(key);
          resident = resident.filter((k) => k !== key);
          throw error;
        });
      cache.set(key, promise);
    }
    touch(key);
    return cache.get(key);
  }

  function sourceSize(source) {
    const width = source.videoWidth || source.naturalWidth || source.width;
    const height = source.videoHeight || source.naturalHeight || source.height;
    if (!width || !height) {
      throw new Error('影像尚未準備好');
    }
    return { width, height };
  }

  let scratchCanvas = null;
  /** OWLv2 訓練時把影像補成正方形（右、下補 0.5 灰），而不是拉伸；這裡照做。 */
  const OWL_PAD_COLOR = 'rgb(128, 128, 128)';

  /**
   * 影片或圖片先畫到一張原始尺寸、未鏡像的畫布，再交給模型。
   * @param {CanvasImageSource} source
   * @param {{ padSquare?: boolean }} [options]
   */
  async function toRawImage(source, { padSquare = false } = {}) {
    const hf = await library();
    const { width, height } = sourceSize(source);
    const side = Math.max(width, height);
    if (!scratchCanvas) {
      scratchCanvas = document.createElement('canvas');
    }
    scratchCanvas.width = padSquare ? side : width;
    scratchCanvas.height = padSquare ? side : height;
    const context = scratchCanvas.getContext('2d', { willReadFrequently: true });
    if (padSquare) {
      context.fillStyle = OWL_PAD_COLOR;
      context.fillRect(0, 0, side, side);
    }
    context.drawImage(source, 0, 0, width, height);
    return hf.RawImage.fromCanvas(scratchCanvas);
  }

  /** 把 [x, y, w, h] 裁在原圖範圍內（補邊區域的框要切掉）。 */
  function clipBox([x, y, w, h], { width, height }) {
    const x1 = Math.min(Math.max(x, 0), width);
    const y1 = Math.min(Math.max(y, 0), height);
    const x2 = Math.min(Math.max(x + w, 0), width);
    const y2 = Math.min(Math.max(y + h, 0), height);
    return [x1, y1, x2 - x1, y2 - y1];
  }

  /**
   * @param {string} key
   * @param {CanvasImageSource} source
   * @param {{ maxBoxes: number, minScore: number, size?: { width: number, height: number } }} options
   *   size：把影像縮成多大交給模型（寬高都是 32 的倍數）。預設是模型原本的 640×640，最準；
   *   攝影機連續辨識時 mode-detect 會傳比較小、長寬比照畫面的大小（見 js/core/pacing.js 的 inputSize）
   * @returns {Promise<{ class: string, score: number, bbox: number[] }[]>} 與舊版 COCO-SSD 相同的格式
   */
  async function detect(key, source, { maxBoxes, minScore, size = pacing.FULL_SIZE }) {
    const loaded = await load(key);
    const { width, height } = sourceSize(source);
    const frame = root.VisionApp.detectClient.modelFrame(source, { width, height }, { readBack: !loaded.worker, size });
    let output;
    if (loaded.worker) {
      output = await loaded.run(await createImageBitmap(frame));
    } else {
      const hf = await library();
      const { data } = frame.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, size.width, size.height);
      // D-FINE 的前處理只有縮放與乘 1/255（不正規化、不補邊），自己做就能用任意輸入大小
      const planar = pixels.rgbaToPlanar(data, size.width, size.height, pixels.UNIT_SCALE);
      const input = new hf.Tensor('float32', planar, [1, 3, size.height, size.width]);
      const result = await loaded.model({ pixel_values: input });
      output = { logits: result.logits.data, boxes: result.pred_boxes.data, dims: result.logits.dims };
    }
    const id2label = loaded.worker ? loaded.id2label : loaded.model.config.id2label;
    const [, numQueries, numClasses] = output.dims;
    // D-FINE 的框是相對於輸入影像的比例（0～1）；輸入是把整張原圖縮放成那個大小，所以直接乘上原圖寬高就是原圖座標
    return detr
      .decode({ logits: output.logits, boxes: output.boxes, numQueries, numClasses, width, height, maxResults: maxBoxes, minScore })
      .filter((d) => !labels.isPlaceholderLabel(id2label[d.classIndex]))
      .map((d) => ({ class: labels.canonicalLabel(id2label[d.classIndex]), score: d.score, bbox: d.bbox }));
  }

  /** @param {import('../core/prompts').LabelPrompt[]} targets 只會使用有英文的類別 */
  async function findObjects(key, source, targets, minScore) {
    const { runner } = await load(key);
    const size = sourceSize(source);
    const image = await toRawImage(source, { padSquare: true });
    const byQuery = new Map(targets.map((t) => [t.query, t.display]));
    const found = await runner(image, Array.from(byQuery.keys()), { threshold: minScore });
    return found
      .map((d) => ({ class: byQuery.get(d.label) || d.label, score: d.score, bbox: clipBox(detr.cornersToBbox(d.box), size) }))
      .filter((d) => d.bbox[2] > 0 && d.bbox[3] > 0);
  }

  let squashCanvas = null;

  /**
   * 把整張影像「拉伸」成 size×size（timm 對 EVA-02 的設定：crop_mode = squash，不裁切），
   * 用瀏覽器的高品質縮放（接近 bicubic）。
   * @returns {ImageData}
   */
  function squashedPixels(source, size) {
    const { width, height } = sourceSize(source);
    if (!squashCanvas) {
      squashCanvas = document.createElement('canvas');
    }
    squashCanvas.width = size;
    squashCanvas.height = size;
    const context = squashCanvas.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, 0, 0, width, height, 0, 0, size, size);
    return context.getImageData(0, 0, size, size);
  }

  async function classifyRaw({ model, raw, id2label }, source, topK) {
    const hf = await library();
    const { data } = squashedPixels(source, raw.size);
    const input = new hf.Tensor('float32', pixels.rgbaToPlanar(data, raw.size, raw.size), [1, 3, raw.size, raw.size]);
    const output = await model({ [raw.input]: input });
    const logits = output[raw.output];
    if (!logits) {
      throw new Error('模型輸出格式不符');
    }
    return pixels
      .softmaxTopK(logits.data, topK)
      .map(({ index, probability }) => ({ className: id2label[index] || `#${index}`, probability }));
  }

  async function classify(key, source, topK) {
    const loaded = await load(key);
    if (loaded.raw) {
      return classifyRaw(loaded, source, topK);
    }
    const output = await loaded.runner(await toRawImage(source), { top_k: topK });
    return output.map((p) => ({ className: p.label, probability: p.score }));
  }

  /** 最近一組候選類別的文字特徵；類別沒變時每張影像只需要跑影像模型。 */
  let textMemo = { owner: null, key: '', rows: null };

  /**
   * 不用 zero-shot pipeline：它會把文字補到 tokenizer 的 model_max_length，而 SigLIP 2 的設定檔寫的是 1e30，
   * 結果是「Invalid array length」。這裡照 SigLIP 2 官方說明，固定補到 64 個 token（訓練時的長度）。
   */
  async function textRows(loaded, sentences) {
    const memoKey = sentences.join('\n');
    if (textMemo.owner === loaded && textMemo.key === memoKey) {
      return textMemo.rows;
    }
    const inputs = loaded.tokenizer(sentences, { padding: 'max_length', max_length: SIGLIP_TEXT_TOKENS, truncation: true });
    const { pooler_output } = await loaded.textModel(inputs);
    const rows = zeroshot.rowsOf(pooler_output.data, pooler_output.dims);
    textMemo = { owner: loaded, key: memoKey, rows };
    return rows;
  }

  /**
   * 每個類別用 sigmoid 各自打分（SigLIP 的定義，常數在 catalog），所以加起來不一定是 100%。
   * @param {string} key @param {CanvasImageSource} source @param {import('../core/prompts').LabelPrompt[]} targets
   */
  async function describe(key, source, targets) {
    const loaded = await load(key);
    const rows = await textRows(
      loaded,
      targets.map((t) => prompts.hypothesis(t)),
    );
    const { pixel_values } = await loaded.processor(await toRawImage(source));
    const { pooler_output } = await loaded.visionModel({ pixel_values });
    const scores = zeroshot.scores(pooler_output.data, rows, catalog.findModel(key).siglip);
    return targets
      .map((t, i) => ({ name: t.display, probability: scores[i] }))
      .sort((a, b) => b.probability - a.probability);
  }

  /** @returns {Promise<Float32Array>} 影像的特徵向量（DINOv3 的 CLS / pooler 輸出） */
  async function embed(key, source) {
    const { processor, model } = await load(key);
    const output = await model(await processor(await toRawImage(source)));
    return detr.firstVector(output.pooler_output || output.last_hidden_state);
  }

  /** @returns {Promise<'webgpu'|'wasm'|null>} 模型實際使用的裝置；尚未載入回傳 null */
  async function deviceOf(key) {
    const entry = cache.get(key);
    return entry ? (await entry).device : null;
  }

  /** @returns {Promise<boolean>} 這個模型在專用的背景執行緒裡執行（狀態列顯示用） */
  async function inWorker(key) {
    const entry = cache.get(key);
    return entry ? Boolean((await entry).worker) : false;
  }

  /** @returns {Promise<string>} 本來要在背景執行緒執行、卻改回主執行緒的原因；沒有就是空字串 */
  async function fallbackReason(key) {
    const entry = cache.get(key);
    return entry ? (await entry).fallbackReason || '' : '';
  }

  /**
   * CPU 執行環境的實際狀態，給狀態列與確認框顯示。threads 在第一個模型建立後才由 ONNX Runtime 決定。
   * 需在 initBackend() 完成後呼叫，background 才是最後的設定。
   * gpu 用來說明「為什麼這個模型用 CPU」：整台沒有 WebGPU，或顯示卡不支援 shader-f16。
   * @returns {Promise<{ background: boolean, threads: number|null, fromFile: boolean, gpu: string }>}
   */
  async function cpuRuntime() {
    const hf = await library();
    const wasm = hf.env.backends.onnx.wasm;
    return {
      background: Boolean(wasm.proxy),
      threads: Number.isFinite(wasm.numThreads) ? wasm.numThreads : null,
      fromFile: Boolean(root.location && root.location.protocol === 'file:'),
      gpu: knownGpu,
    };
  }

  root.VisionApp = Object.assign({}, root.VisionApp, {
    models: Object.freeze({
      deviceProfile,
      guarded,
      lastCrashMessage,
      initBackend,
      knownDevice,
      onProgress,
      approve,
      load,
      isConsentError,
      deviceOf,
      inWorker,
      fallbackReason,
      isReleasedError,
      markIdle,
      cpuRuntime,
      detect,
      findObjects,
      classify,
      describe,
      embed,
    }),
  });
})(self);
