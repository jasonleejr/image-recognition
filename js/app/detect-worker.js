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
 * 輸入大小：D-FINE 訓練時是 640×640，但模型本身接受其他邊長（32 的倍數）。攝影機連續辨識時主執行緒會送比較小的
 * 影像過來（見 js/core/pacing.js），所以這裡不用函式庫的前處理（它固定縮成 640），自己轉成模型要的格式：
 * 0–1 的 RGB、通道分開排列。六個 D-FINE 的 preprocessor_config.json 在固定的 commit 上都一樣
 * （只縮放、乘 1/255、不正規化、不補邊；2026-11-28 核對）。
 *
 * 訊息：
 *   收 init    { libraryUrl, wasmPaths, ortVersion, repo, revision, siteModelPath, dtype, device, warmSize: { width, height } }
 *             （siteModelPath：網站自己的模型資料夾網址，只有自己訓練的模型有；其他模型是空字串）
 *      → 送 progress { percent }（下載進度）、ready { device, id2label }（device 是實際使用的裝置）
 *   收 detect  { id, bitmap }（ImageBitmap 的寬高就是這次的輸入大小，都是 32 的倍數；轉移所有權）
 *      → 送 result { id, logits, boxes, dims }（模型原始輸出，主執行緒用 detr.decode 解碼）
 *   任何失敗 → 送 error { id?, message }
 */
import '../core/pixels.js';

const { pixels } = self.VisionCore;
/** 沒有指定暖機大小時用模型原本的輸入邊長。 */
const DEFAULT_SIDE = 640;

let hf = null;
let model = null;
let canvas = null;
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

/**
 * 建立模型。siteModelPath 有值時是這個網站自己 models/ 資料夾裡的模型（自己訓練的）：
 * 打開本機模型功能、只從那個網址下載，不經過 Hugging Face（這個執行緒只載入這一個模型，不必再關掉）。
 */
function buildModel({ repo, revision, siteModelPath }, options) {
  if (siteModelPath) {
    if (!/^https?:\/\//.test(siteModelPath)) {
      throw new Error('模型資料夾的網址不正確');
    }
    hf.env.allowLocalModels = true;
    hf.env.localModelPath = siteModelPath;
    return hf.AutoModelForObjectDetection.from_pretrained(repo, { ...options, local_files_only: true });
  }
  return hf.AutoModelForObjectDetection.from_pretrained(repo, { ...options, revision });
}

/** 先試要求的裝置；顯示卡不能用或建立失敗時改用 CPU（D-FINE 在 CPU 上用 8-bit，檔案小很多）。 */
async function createModel(message) {
  const { dtype, device } = message;
  const progress_callback = (info) => {
    if (info && info.status === 'progress_total' && Number.isFinite(info.progress)) {
      post({ type: 'progress', percent: info.progress });
    }
  };
  const build = (target) => buildModel(message, { dtype: dtype[target], device: target, progress_callback });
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

/** 把 width×height 的 RGBA 像素交給模型，回傳原始輸出。 */
function runModel(rgba, width, height) {
  const input = new hf.Tensor('float32', pixels.rgbaToPlanar(rgba, width, height, pixels.UNIT_SCALE), [1, 3, height, width]);
  return model({ pixel_values: input });
}

/** 暖機用的輸入大小；主執行緒沒有給、或給的不是正整數時，用模型原本的大小。 */
function warmSizeOf(message) {
  const { width, height } = message.warmSize || {};
  const valid = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0;
  return valid ? { width, height } : { width: DEFAULT_SIDE, height: DEFAULT_SIDE };
}

/**
 * 暖機：先用一張空白影像跑一次。顯示卡第一次執行模型時要先把運算編譯好，實測可能要好幾秒到十幾秒；
 * 在「載入中」的時候先做掉，使用者打開攝影機時第一張就能馬上出結果。用攝影機一開始會用的輸入大小暖機。
 */
async function warmUp({ width, height }) {
  await runModel(new Uint8ClampedArray(width * height * 4), width, height);
}

async function init(message) {
  const warmSize = warmSizeOf(message);
  // 先確認這個瀏覽器能在背景執行緒裡用畫布（舊版 Safari 不行），不行就在下載模型之前就失敗，交回主執行緒處理
  canvas = new OffscreenCanvas(warmSize.width, warmSize.height);
  context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('這個瀏覽器不能在背景執行緒裡使用畫布');
  }
  hf = await loadLibrary(message);
  const { created, used } = await createModel(message);
  model = created;
  try {
    await warmUp(warmSize);
    return { device: used, id2label: model.config.id2label };
  } catch (error) {
    if (used !== 'webgpu') {
      throw error;
    }
    // 顯示卡第一次執行就失敗（編譯失敗或顯示卡被重設）：在這個執行緒裡改用 CPU，畫面一樣不會卡
    await model.dispose();
    model = await buildModel(message, { dtype: message.dtype.wasm, device: 'wasm' });
    await warmUp(warmSize);
    return { device: 'wasm', id2label: model.config.id2label };
  }
}

async function detect(bitmap) {
  const { width, height } = bitmap;
  try {
    if (!(width > 0) || !(height > 0)) {
      throw new Error('送進背景執行緒的影像是空的');
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.drawImage(bitmap, 0, 0, width, height);
  } finally {
    bitmap.close();
  }
  const output = await runModel(context.getImageData(0, 0, width, height).data, width, height);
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
