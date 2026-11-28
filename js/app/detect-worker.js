/**
 * 物件偵測專用的背景執行緒（手機、平板用；由 models.js 的 createWorkerDetector 建立）。
 *
 * 為什麼另外開：ONNX Runtime 自己的背景執行（proxy）只支援 CPU，用顯示卡時模型只能在主執行緒跑，
 * 主執行緒一忙，攝影機畫面就會一卡一卡。在這個執行緒裡載入 D-FINE 並推論（能用顯示卡就用顯示卡），
 * 主執行緒只負責畫畫面。
 *
 * 安全：函式庫與 ONNX Runtime 用主執行緒已經依 SRI 雜湊驗證過的 blob 網址載入，不會另外向 CDN 下載未驗證的版本；
 * 模型檔一樣固定在 catalog 記錄的 commit（revision）。
 *
 * 訊息：
 *   收 init    { libraryUrl, wasmPaths, ortVersion, repo, revision, dtype, device }
 *      → 送 progress { percent }（下載進度）、ready { device, id2label }（device 是實際使用的裝置）
 *   收 detect  { id, bitmap }（640×640 的 ImageBitmap，轉移所有權）
 *      → 送 result { id, logits, boxes, dims }（模型原始輸出，主執行緒用 detr.decode 解碼）
 *   任何失敗 → 送 error { id?, message }
 */
const INPUT_SIDE = 640; // D-FINE 的前處理固定縮成 640×640、不保留長寬比（preprocessor_config.json）

let hf = null;
let processor = null;
let model = null;
let context = null;

function post(message, transfer = []) {
  self.postMessage(message, transfer);
}

/** 這個執行緒裡真的拿得到顯示卡嗎？（有些瀏覽器只在主執行緒提供 WebGPU） */
async function gpuUsable() {
  if (!self.navigator || !self.navigator.gpu) {
    return false;
  }
  try {
    return Boolean(await self.navigator.gpu.requestAdapter());
  } catch (error) {
    return false;
  }
}

async function loadLibrary({ libraryUrl, wasmPaths, ortVersion }) {
  // 只接受主執行緒驗證過內容後做出來的 blob 網址，不會去載入任何外部網址
  if (typeof libraryUrl !== 'string' || !libraryUrl.startsWith('blob:')) {
    throw new Error('函式庫網址不是驗證過的本機內容，已停止載入');
  }
  const library = await import(libraryUrl);
  const version = library.env.backends.onnx.versions && library.env.backends.onnx.versions.web;
  if (version !== ortVersion) {
    throw new Error(`ONNX Runtime 版本不符（${version}），請重新整理頁面`);
  }
  library.env.backends.onnx.wasm.wasmPaths = wasmPaths;
  library.env.allowLocalModels = false;
  library.env.useBrowserCache = true;
  return library;
}

/** 先試要求的裝置；顯示卡不能用或建立失敗時改用 CPU（D-FINE 在 CPU 上用 8-bit，檔案小很多）。 */
async function createModel({ repo, revision, dtype, device }) {
  const progress_callback = (info) => {
    if (info && info.status === 'progress_total' && Number.isFinite(info.progress)) {
      post({ type: 'progress', percent: info.progress });
    }
  };
  const build = (target) =>
    hf.AutoModelForObjectDetection.from_pretrained(repo, { revision, dtype: dtype[target], device: target, progress_callback });
  const wanted = device === 'webgpu' && (await gpuUsable()) ? 'webgpu' : 'wasm';
  try {
    return { created: await build(wanted), used: wanted };
  } catch (error) {
    if (wanted !== 'webgpu') {
      throw error;
    }
    return { created: await build('wasm'), used: 'wasm' };
  }
}

/**
 * 暖機：先用一張空白影像跑一次。顯示卡第一次執行模型時要先把運算編譯好，實測可能要好幾秒到十幾秒；
 * 在「載入中」的時候先做掉，使用者打開攝影機時第一張就能馬上出結果。
 */
async function warmUp() {
  const blank = new hf.RawImage(new Uint8ClampedArray(INPUT_SIDE * INPUT_SIDE * 4), INPUT_SIDE, INPUT_SIDE, 4);
  await model(await processor(blank));
}

async function init(message) {
  // 先確認這個瀏覽器能在背景執行緒裡用畫布（舊版 Safari 不行），不行就在下載模型之前就失敗，交回主執行緒處理
  context = new OffscreenCanvas(INPUT_SIDE, INPUT_SIDE).getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('這個瀏覽器不能在背景執行緒裡使用畫布');
  }
  hf = await loadLibrary(message);
  processor = await hf.AutoProcessor.from_pretrained(message.repo, { revision: message.revision });
  const { created, used } = await createModel(message);
  model = created;
  try {
    await warmUp();
    return { device: used, id2label: model.config.id2label };
  } catch (error) {
    if (used !== 'webgpu') {
      throw error;
    }
    // 顯示卡第一次執行就失敗（編譯失敗或顯示卡被重設）：在這個執行緒裡改用 CPU，畫面一樣不會卡
    await model.dispose();
    model = await hf.AutoModelForObjectDetection.from_pretrained(message.repo, {
      revision: message.revision,
      dtype: message.dtype.wasm,
      device: 'wasm',
    });
    await warmUp();
    return { device: 'wasm', id2label: model.config.id2label };
  }
}

async function detect(bitmap) {
  try {
    context.drawImage(bitmap, 0, 0, INPUT_SIDE, INPUT_SIDE);
  } finally {
    bitmap.close();
  }
  const { data } = context.getImageData(0, 0, INPUT_SIDE, INPUT_SIDE);
  const image = new hf.RawImage(data, INPUT_SIDE, INPUT_SIDE, 4);
  const output = await model(await processor(image));
  // 複製成獨立的陣列再轉移所有權，不會動到 ONNX Runtime 內部的記憶體
  const logits = Float32Array.from(output.logits.data);
  const boxes = Float32Array.from(output.pred_boxes.data);
  return { logits, boxes, dims: output.logits.dims };
}

self.onmessage = async ({ data: message }) => {
  try {
    if (message.type === 'init') {
      post({ type: 'ready', ...(await init(message)) });
    } else if (message.type === 'detect') {
      const result = await detect(message.bitmap);
      post({ type: 'result', id: message.id, ...result }, [result.logits.buffer, result.boxes.buffer]);
    }
  } catch (error) {
    post({ type: 'error', id: message.id, message: error && error.message ? error.message : String(error) });
  }
};
