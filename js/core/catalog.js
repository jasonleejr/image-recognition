/**
 * 模型目錄：系統用到的每一個 AI 模型、它的公開評測分數、資料來源與授權。
 *
 * 這份資料同時是「程式設定」與「文件」：
 *  - models.js 依這裡的 repo / revision / dtype 下載模型，依 RUNTIME 驗證從 CDN 下載的程式檔；
 *  - 畫面上的「模型與資料來源」表格也直接由這份資料產生，數字只維護一份。
 *
 * 選型原則（每一項能力都一樣）：
 *  1. 只考慮「能在 Chrome / Edge 瀏覽器內執行、權重公開、有 ONNX 版本」的模型——
 *     這樣影像才不必上傳，也不需要申請 API 金鑰或綁信用卡。
 *  2. 在這些模型裡，選該能力最常用公開評測上分數最高者，當作預設（tier: 'best'）；
 *     但論文分數是原始精度（fp32）的成績，瀏覽器實際執行的檔案若經過量化，必須實測量化後沒有明顯變差，
 *     否則改選「實際執行的檔案」實測較好的那一個（自訂辨識就是這種情況）。
 *  3. 另外提供較小的版本（tier: 'light'），給沒有獨立顯示卡或網路較慢的電腦使用。
 *     物件偵測另有兩個手機版（tier: 'mobile'），給手機、平板與記憶體少的電腦用（見 defaultModel、deviceFor）：
 *     有顯示卡時用 D-FINE-S（mobileDevice: 'webgpu'），只能用 CPU 時用計算量最小的 D-FINE-N（mobileDevice: 'wasm'）。
 *     iPhone 用 CPU 跑 D-FINE-M 每張約 5 秒，攝影機框框跟不上；準確率的代價照實標在分數上。
 *  3a. 物件偵測的預設、輕量、手機（顯示卡）三個版本都用 Objects365 訓練的 D-FINE：認得 365 類
 *     （COCO 只有 80 類，手機、鍵盤以外的日常用品大多不認得）。兩個資料集的 AP 不能互相比較——
 *     Objects365 類別多、比較難，同一個模型在上面的分數一定比較低。只需要 COCO 80 類、想要 COCO 上
 *     最高分數的人，可以在「模型」選單改選 80 類版（tier: 'alt'）。D-FINE-N 官方只有 COCO 版，所以仍是 80 類。
 *  4. 分數更高但沒有採用的模型列在 REJECTED，寫明原因。它們是我查到的、包含各能力目前公開權重最高分的模型，
 *     不是全世界所有模型的清單。
 *
 * 各模型用哪一種精度（dtype）是實測決定的（2026-11-27，COCO val2017 照片與官方標註；詳見 README「精度實測」）：
 *  - 8-bit（q8，動態量化）會讓 SigLIP 2 明顯變差：B/16 在 80 類零樣本分類 Top-1 由 61/100 掉到 36/100；
 *    4-bit（q4，只量化權重、運算仍是 fp32）是 61/100，與 fp32 相同。所以 SigLIP 2 的影像模型兩種裝置都用 q4；
 *    文字模型在 CPU 用 q4，在顯示卡用 fp16（q4 文字模型在 WebGPU 上建立失敗）。
 *  - q4f16 / fp16（運算用半精度）在 WebGPU 上實測出過兩次錯：D-FINE 偵測不到物件、ConvNeXt V2 輸出 NaN；
 *    也有 SigLIP 2 g/16 的 q4f16 把貓的照片排成「汽車」第一的報告（我沒有重現）。所以只在實際照片上確認過的地方用：
 *    OWLv2（fp16 與 CPU 版結果一致）、SigLIP 2 的文字模型（fp16，影像模型仍是 q4）。
 *  - 自訂辨識：在實際用法（KNN 比對物件裁切）上實測，ViT-B fp32 比論文分數較高的 ViT-L fp32 好，
 *    所以預設是 ViT-B fp32（見 MODELS 裡的註解與 README）。
 *  - D-FINE：顯示卡用 fp32；CPU 用 8-bit，召回率與 fp32 相同（見 README）。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { catalog: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** 超過這個下載量（MB）的模型，第一次使用前先問使用者。 */
  const CONSENT_LIMIT_MB = 100;
  const DEVICES = Object.freeze(['webgpu', 'wasm']);
  /** 顯示卡能力：沒有 WebGPU / 有 WebGPU 但不支援 shader-f16 / 支援 shader-f16。 */
  const GPU_LEVELS = Object.freeze(['none', 'webgpu', 'webgpu-f16']);
  /** 運算本身用半精度的權重格式，需要顯示卡支援 shader-f16。 */
  const F16_DTYPES = Object.freeze(['fp16', 'q4f16']);
  /** 同時留在記憶體的模型數上限。 */
  const MAX_RESIDENT = 2;
  /** 手機、平板與記憶體少的電腦：一次只留一個模型，切換模式時先釋放舊的再載入新的。 */
  const CONSTRAINED_MAX_RESIDENT = 1;
  /**
   * CPU（WASM）模式下，同時留在記憶體的模型總下載量上限（MB）。
   * 所有模型共用同一塊 WebAssembly 記憶體（最多 4 GB）。實測：EVA-02-L（1.2 GB）還在記憶體時，
   * 再載入 1.9 GB 的模型會失敗（failed to allocate a buffer），所以大型模型一次只留一個。
   */
  const WASM_BUDGET_MB = 2000;
  /** CPU 模式下，超過這個下載量的模型建立與推論都要以「分鐘」計，確認框會先提醒。 */
  const SLOW_ON_CPU_MB = 400;
  /**
   * 超過這個下載量的模型，不論用顯示卡或 CPU，載入前都先釋放其他所有模型。
   * 用顯示卡時，ONNX Runtime 建立模型的過程仍要先把整個檔案放進 WebAssembly 記憶體；
   * 實測 SigLIP 2 g/16（2.2 GB）在另一個模型還在時建立失敗（std::bad_alloc）。
   */
  const EXCLUSIVE_MB = 1500;
  /** 瀏覽器回報的記憶體（GB）不超過這個值時，視為資源有限的裝置，預設用輕量版。 */
  const LOW_MEMORY_GB = 4;
  /** 行動裝置瀏覽器的 User-Agent 特徵（Android、iPhone、舊版 iPad 與其他標示 Mobile 的瀏覽器）。 */
  const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile/i;
  /** iPhone、iPod 與舊版 iPad 的 User-Agent；iPhone 上的 Chrome（CriOS）、Firefox（FxiOS）也一樣帶 iPhone。 */
  const APPLE_MOBILE_UA = /iPhone|iPad|iPod/;

  const deepFreeze = (value) => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(deepFreeze);
      Object.freeze(value);
    }
    return value;
  };

  const ORT_DIST = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/dist/';

  /**
   * 執行時從 CDN 下載的程式檔：固定版本，並記錄 SHA-384（SRI）。models.js 用 fetch(url, { integrity }) 下載，
   * 雜湊不符時瀏覽器直接拒絕，檔案不會被執行。ortVersion 必須等於函式庫內建的 ONNX Runtime 版本。
   */
  const RUNTIME = deepFreeze({
    library: {
      name: 'Transformers.js 4.3.2',
      url: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js',
      integrity: 'sha384-xFDNfwR3J/vPYzGjMr1VSM8LHIcA+ii2Ha4x+6WAuISKpT9I0dxgF/mVQW+I0kSd',
      type: 'text/javascript',
    },
    ortVersion: '1.31.0-dev.20260914-8d85527a0',
    ortFactory: {
      name: 'ONNX Runtime Web（.mjs）',
      url: `${ORT_DIST}ort-wasm-simd-threaded.asyncify.mjs`,
      integrity: 'sha384-ik7L7J2uXfXmGuWHh3yOUDPpUslz/dJjcvZgdX5hcItLjxlkEpUF7mpCcATr3Dg8',
      type: 'text/javascript',
    },
    ortWasm: {
      name: 'ONNX Runtime Web（.wasm）',
      url: `${ORT_DIST}ort-wasm-simd-threaded.asyncify.wasm`,
      integrity: 'sha384-JuzrCV6BUmTUbsgNhgU94qo0vZ4l3w0VqgQAKPm0La2hXL9kmv8P9pGenfsWJY9c',
      type: 'application/wasm',
    },
  });

  const CAPABILITIES = deepFreeze([
    { id: 'detect', title: '物件偵測', task: 'detr', summary: '框出畫面中的物件（最多 365 類，中文名稱）' },
    { id: 'find', title: '用文字找物件', task: 'open-vocab', summary: '輸入想找的東西，例如「杯子=cup」，系統把它框出來' },
    { id: 'classify', title: '影像分類', task: 'image-classification', summary: '整張畫面最像 ImageNet 1000 類中的哪一類' },
    { id: 'describe', title: '自訂文字分類', task: 'zero-shot', summary: '自己寫幾個候選類別，判斷畫面最符合哪一個，不必收集樣本' },
    { id: 'custom', title: '自訂辨識', task: 'embedding', summary: '自己收集樣本、訓練專屬分類器（例如剪刀石頭布）' },
  ]);

  const OBJECTS365_LICENSE = 'Apache-2.0；Objects365 訓練的權重另受該資料集條款約束';
  /** D-FINE 的訓練版本：認得幾類、公開分數是在哪個資料集上量的。 */
  const DFINE_TRAINING = deepFreeze({
    obj365: { classes: 365, benchmark: 'Objects365 val', text: '只用 Objects365 訓練', license: OBJECTS365_LICENSE },
    obj2coco: { classes: 80, benchmark: 'COCO val2017', text: 'Objects365 預訓練 → COCO 微調', license: OBJECTS365_LICENSE },
    coco: { classes: 80, benchmark: 'COCO val2017', text: '只用 COCO 訓練', license: 'Apache-2.0' },
  });

  /**
   * D-FINE 的一個版本。同一系列只差在大小（size）與訓練資料（training），其餘設定都一樣：
   * 顯示卡用 fp32、CPU 用 8-bit（見檔頭的精度說明），來源是官方 GitHub 的分數表與 onnx-community 的 ONNX 檔。
   * @param {{ size: 'x'|'m'|'s'|'n', training: 'obj365'|'obj2coco'|'coco', tier: 'best'|'light'|'mobile'|'alt',
   *   mobileDevice?: 'webgpu'|'wasm', revision: string, downloadMB: { webgpu: number, wasm: number },
   *   ap: number, note?: string, released?: string, threshold?: number }} options
   *   ap：官方公布的 AP（Objects365 版是完整驗證集的 APval）；
   *   threshold：畫面上預設的信心門檻（0～1）。D-FINE-N 給的分數普遍偏低——實測同一張街景照片上，清楚的行人、紅綠燈
   *   只有 55～59%，D-FINE-S 是 90% 以上——用 50% 會漏掉一半以上，所以它預設 35%
   * @returns {object} MODELS 的一項
   */
  function dfine({ size, training, tier, mobileDevice, revision, downloadMB, ap, note = '', released = '2024-10', threshold = 0.5 }) {
    const train = DFINE_TRAINING[training];
    const repo = `onnx-community/dfine_${size}_${training}-ONNX`;
    return {
      key: `dfine-${size}-${training}`,
      capability: 'detect',
      tier,
      ...(mobileDevice ? { mobileDevice } : {}),
      classes: train.classes,
      threshold,
      name: `D-FINE-${size.toUpperCase()} · ${train.classes} 類`,
      variant: note ? `${train.text}；${note}` : train.text,
      repo,
      revision,
      dtype: { webgpu: 'fp32', wasm: 'q8' },
      downloadMB,
      score: { benchmark: train.benchmark, metric: 'AP', value: ap },
      released,
      license: train.license,
      sources: [
        { label: 'D-FINE 論文 arXiv:2410.13842', url: 'https://arxiv.org/abs/2410.13842' },
        { label: 'D-FINE 官方 GitHub（分數表）', url: 'https://github.com/Peterande/D-FINE' },
        { label: 'ONNX 權重（Hugging Face）', url: `https://huggingface.co/${repo}` },
      ],
    };
  }

  /**
   * revision：Hugging Face 上的 commit。所有檔案（模型、processor、tokenizer）都從這個 commit 下載，
   * 對方之後在 main 重新匯出也不會在背後換掉我們實測過的檔案。
   */
  const MODELS = deepFreeze([
    dfine({
      size: 'x',
      training: 'obj365',
      tier: 'best',
      revision: '8b0ccdfc94d2a405acaaeceade13b6d2b4fccd16',
      downloadMB: { webgpu: 252, wasm: 65 },
      ap: 49.5,
      released: '2024-10（ICLR 2025 Spotlight）',
    }),
    dfine({ size: 'm', training: 'obj365', tier: 'light', revision: 'f78e69849ffb6dfacbc648b61a11b3af83a06204', downloadMB: { webgpu: 79, wasm: 21 }, ap: 38.6 }),
    // 手機版（有顯示卡）：計算量 25 GFLOPs，約 D-FINE-M（57）的一半，fp32 檔案也只有一半
    dfine({
      size: 's',
      training: 'obj365',
      tier: 'mobile',
      mobileDevice: 'webgpu',
      revision: 'a61e4cdfe4f9d3188a305d91e37dbf38688ffbb8',
      downloadMB: { webgpu: 42, wasm: 11 },
      ap: 31.0,
      note: '手機用顯示卡時的預設',
    }),
    // 手機版（只能用 CPU，或在顯示卡上被系統關掉過）：計算量 7 GFLOPs，約 D-FINE-M 的八分之一；官方沒有 Objects365 版
    dfine({
      size: 'n',
      training: 'coco',
      tier: 'mobile',
      mobileDevice: 'wasm',
      revision: '380d2839c327efaf65dd0fe0c2c10ab7fadd5473',
      downloadMB: { webgpu: 15, wasm: 5 },
      ap: 42.8,
      note: '手機只用 CPU 時的預設',
      threshold: 0.35,
    }),
    // 只需要 COCO 80 類的人用：COCO 上的分數比 365 類版高（兩個資料集的 AP 不能互相比較）
    dfine({
      size: 'x',
      training: 'obj2coco',
      tier: 'alt',
      revision: '4d3a85a6c29f55a5346fabaf9728f5f3751f947a',
      downloadMB: { webgpu: 251, wasm: 65 },
      ap: 59.3,
      note: 'COCO 80 類上分數最高',
      released: '2024-10（ICLR 2025 Spotlight）',
    }),
    dfine({ size: 'm', training: 'obj2coco', tier: 'alt', revision: 'a2e1133c83887da7d5a000a025594b9d69fef5c2', downloadMB: { webgpu: 79, wasm: 21 }, ap: 55.1 }),
    /**
     * 自己從零訓練的模型（training/detector.py；隨機初始化，沒有用任何別人的預訓練權重；Kaggle 免費 GPU 訓練 6.7 小時）。
     * 檔案放在這個網站自己的 models/ 資料夾（local: true），不經過 Hugging Face；資料夾名稱帶版本，
     * 換新模型時換資料夾，瀏覽器快取不會拿到舊檔。輸出格式在匯出時換成和 D-FINE 一樣，沿用同一套解碼程式。
     * 分數是在 Open Images 驗證集 1,255 張照片上、每張照片的 30 類都評的 mAP@0.5（比官方只評人工確認過的類別嚴格）；
     * 和 D-FINE 的 AP 是不同資料集、不同算法，不能互相比較。
     * threshold 0.3：同一批照片上 F1 最高的門檻（準確 47%、找到 40%；沒被標註的真實物體也算錯，實際準確率會高一些）。
     */
    {
      key: 'own-detector-v2',
      capability: 'detect',
      tier: 'own',
      classes: 30,
      threshold: 0.3,
      // 訓練時的輸入邊長：圖片與暫停的畫面用這個大小（不是 D-FINE 的 640）；攝影機也不超過它。
      // 實測同一張公車照片：416 時框一次（66%），640 時同一台公車被框 8 次（物體比訓練時看過的大太多）
      fullSide: 416,
      name: '自己訓練的模型 · 30 類',
      variant: '從零訓練（隨機初始化），Open Images 30 類日常物品、5.2 萬張照片，輸入 416×416，165 萬個參數',
      repo: 'own-detector-v2',
      local: true,
      dtype: { webgpu: 'fp32', wasm: 'fp32' },
      downloadMB: { webgpu: 6.6, wasm: 6.6 },
      score: { benchmark: 'Open Images val（1,255 張、30 類全評，本系統實測）', metric: 'mAP@0.5', value: 44.2 },
      released: '2026-11',
      license: 'MIT（訓練程式與權重）；訓練資料 Open Images 的標註為 CC BY 4.0',
      sources: [
        { label: '訓練程式（training/detector.py）', url: 'https://github.com/jasonleejr/image-recognition/tree/main/training' },
        { label: 'Open Images 資料集', url: 'https://storage.googleapis.com/openimages/web/index.html' },
      ],
    },
    {
      key: 'owlv2-l14-stft',
      capability: 'find',
      tier: 'best',
      name: 'OWLv2 L/14',
      variant: 'ST+FT 權重（自我訓練＋LVIS 基礎類別微調），輸入 1008×1008',
      repo: 'onnx-community/owlv2-large-patch14-finetuned-ONNX',
      revision: 'c050f38ac058188049c180617179f116d9c7d3a3',
      dtype: { webgpu: 'fp16', wasm: 'q8' },
      downloadMB: { webgpu: 870, wasm: 453 },
      score: { benchmark: 'LVIS val 稀有類別（訓練時沒看過這些類別的框）', metric: 'APr', value: 44.0 },
      released: '2023-06（NeurIPS 2023）',
      license: 'Apache-2.0',
      sources: [
        { label: 'OWLv2 官方 checkpoint 分數表（APr 44.0）', url: 'https://github.com/google-research/scenic/tree/main/scenic/projects/owl_vit' },
        { label: 'OWLv2 論文 arXiv:2306.09683（Table 1 第 15 列，論文值 44.6）', url: 'https://arxiv.org/abs/2306.09683' },
        { label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/owlv2-large-patch14-finetuned-ONNX' },
        { label: 'LVIS 資料集', url: 'https://www.lvisdataset.org/' },
      ],
    },
    {
      key: 'owlv2-b16-ensemble',
      capability: 'find',
      tier: 'light',
      name: 'OWLv2 B/16',
      variant: 'ST/FT ensemble 權重，輸入 960×960',
      repo: 'onnx-community/owlv2-base-patch16-ensemble-ONNX',
      revision: '180d6ef7599bd69bb48db5c72bd49ad03ddfab80',
      dtype: { webgpu: 'fp16', wasm: 'q8' },
      downloadMB: { webgpu: 307, wasm: 163 },
      score: { benchmark: 'LVIS val 稀有類別（訓練時沒看過這些類別的框）', metric: 'APr', value: 40.5 },
      released: '2023-06',
      license: 'Apache-2.0',
      sources: [
        { label: 'OWLv2 官方 checkpoint 分數表（APr 40.5）', url: 'https://github.com/google-research/scenic/tree/main/scenic/projects/owl_vit' },
        { label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/owlv2-base-patch16-ensemble-ONNX' },
      ],
    },
    {
      key: 'eva02-l14-448',
      capability: 'classify',
      tier: 'best',
      name: 'EVA-02-L/14',
      variant: 'MIM（Merged-38M）→ ImageNet-22k → 1k 微調，輸入 448×448',
      repo: 'dnth/eva02_large_patch14_448',
      revision: 'e994b155a88ee9f5696b53710adfb10c58735d8c',
      /**
       * 這個模型沒有 Transformers.js 的設定檔，直接執行 ONNX 檔：
       *  - 檔案是第三方用 timm 官方權重匯出、並把前處理（縮放、正規化）合併進去的版本。
       *  - 輸入是 0–255 的 RGB 浮點數；我們先把影像拉伸成 448×448（timm 設定 crop_mode = squash），
       *    檔案內建的縮放就等於不動作。
       *  - 1000 個類別名稱取自 labelsFrom 的 config.json（同為 ImageNet-1k 標準順序），也固定 commit。
       */
      raw: {
        file: 'merged_model_compose',
        input: 'preprocessing_input_rgb',
        output: 'model_output',
        size: 448,
        labelsFrom: 'Xenova/convnextv2-large-22k-384',
        labelsRevision: 'ff0d488b7056feab595f73188e09cca9d6e3ec9f',
      },
      dtype: { webgpu: 'fp32', wasm: 'fp32' },
      downloadMB: { webgpu: 1246, wasm: 1246 },
      score: { benchmark: 'ImageNet-1k val', metric: 'Top-1', value: 90.0, unit: '%' },
      released: '2023-03（EVA-02 論文）；ONNX 匯出 2024-10',
      license: 'MIT（timm 權重）；ONNX 檔由第三方匯出',
      sources: [
        { label: 'EVA-02 論文 arXiv:2303.11331', url: 'https://arxiv.org/abs/2303.11331' },
        { label: 'timm 模型卡（Top-1 90.054）', url: 'https://huggingface.co/timm/eva02_large_patch14_448.mim_m38m_ft_in22k_in1k' },
        { label: 'timm ImageNet 分數總表（timm 收錄的模型中第 1 名）', url: 'https://github.com/huggingface/pytorch-image-models/blob/main/results/results-imagenet.csv' },
        { label: 'ONNX 檔（第三方匯出，含轉換程式）', url: 'https://huggingface.co/dnth/eva02_large_patch14_448' },
        { label: 'ImageNet 資料集', url: 'https://www.image-net.org/' },
      ],
    },
    {
      key: 'convnextv2-l-384',
      capability: 'classify',
      tier: 'light',
      name: 'ConvNeXt V2-L',
      variant: 'ImageNet-22k 預訓練＋微調，輸入 384×384',
      repo: 'Xenova/convnextv2-large-22k-384',
      revision: 'ff0d488b7056feab595f73188e09cca9d6e3ec9f',
      dtype: { webgpu: 'q4', wasm: 'q4' },
      downloadMB: { webgpu: 156, wasm: 156 },
      score: { benchmark: 'ImageNet-1k val', metric: 'Top-1', value: 88.2, unit: '%' },
      released: '2023-01（CVPR 2023）',
      license: 'CC-BY-NC 4.0（僅限非商業用途）',
      sources: [
        { label: 'ConvNeXt V2 論文 arXiv:2301.00808', url: 'https://arxiv.org/abs/2301.00808' },
        { label: 'ConvNeXt V2 官方 GitHub（分數表）', url: 'https://github.com/facebookresearch/ConvNeXt-V2' },
        { label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/Xenova/convnextv2-large-22k-384' },
      ],
    },
    {
      key: 'siglip2-g16-384',
      capability: 'describe',
      tier: 'best',
      name: 'SigLIP 2 g/16',
      variant: 'giant-opt，輸入 384×384，支援多語言；影像 4-bit 權重',
      repo: 'onnx-community/siglip2-giant-opt-patch16-384-ONNX',
      revision: '5eb77343667e0bd747a4aea8a59746184c3d50a4',
      /**
       * 影像與文字分開載入：合併版的權重是單一個 2.19 GB 檔，瀏覽器實測無法處理（Failed to construct 'Response'）。
       *  - 影像：vision_model_q4（746 MB），兩種裝置相同。
       *  - 文字：顯示卡用 fp16（1417 MB）——4-bit 版在 WebGPU 上建立失敗（operation does not support unaligned accesses）；
       *    CPU 用 4-bit（1446 MB）。文字每組候選類別只算一次。
       * scale = exp(logit_scale)、bias = logit_bias，取自同一個 commit 的合併版 model_q4.onnx 計算圖。
       */
      siglip: { scale: 108.33345794677734, bias: -15.980569839477539 },
      dtype: { webgpu: 'q4', wasm: 'q4' },
      textDtype: { webgpu: 'fp16', wasm: 'q4' },
      downloadMB: { webgpu: 2163, wasm: 2192 },
      score: { benchmark: 'ImageNet-1k 零樣本', metric: 'Top-1', value: 85.0, unit: '%' },
      released: '2025-02',
      license: 'Apache-2.0',
      sources: [
        { label: 'SigLIP 2 論文 arXiv:2502.14786（Table 1）', url: 'https://arxiv.org/abs/2502.14786' },
        { label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/siglip2-giant-opt-patch16-384-ONNX' },
      ],
    },
    {
      key: 'siglip2-b16-224',
      capability: 'describe',
      tier: 'light',
      name: 'SigLIP 2 B/16',
      variant: '輸入 224×224，支援多語言；影像 4-bit 權重',
      repo: 'onnx-community/siglip2-base-patch16-224-ONNX',
      revision: 'ba1f3b0843f24bc5417d38e19c37b287d719b2f4',
      /** 影像 4-bit 63 MB；文字顯示卡 fp16 565 MB、CPU 4-bit 843 MB。常數取自同一個 commit 的合併版 model.onnx 計算圖。 */
      siglip: { scale: 112.66889953613281, bias: -16.771724700927734 },
      dtype: { webgpu: 'q4', wasm: 'q4' },
      textDtype: { webgpu: 'fp16', wasm: 'q4' },
      downloadMB: { webgpu: 628, wasm: 906 },
      score: { benchmark: 'ImageNet-1k 零樣本', metric: 'Top-1', value: 78.2, unit: '%' },
      released: '2025-02',
      license: 'Apache-2.0',
      sources: [{ label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX' }],
    },
    {
      /**
       * 自訂辨識的實際用法是「用 KNN 比對使用者收集的樣本」。論文的檢索分數（Oxford-Hard）是 ViT-L / H+ / 7B 較高，
       * 但在這個用法上實測（COCO 物件裁切 100 個、10 類、本系統的 KNN，K=5）：ViT-B fp32 75/100，
       * ViT-L fp32 65/100（同一批裁切的配對檢定 p = 0.03）；ViT-H+ 的原始精度檔瀏覽器跑不動。所以預設用 ViT-B 的原始精度版；
       * 同一個模型的 4-bit 版 77/100，與原始精度沒有顯著差別（p = 0.75），當輕量版。
       */
      key: 'dinov3-vitb16',
      capability: 'custom',
      tier: 'best',
      name: 'DINOv3 ViT-B/16',
      variant: '由 7B 教師模型蒸餾，LVD-1689M 預訓練；原始精度（fp32）',
      repo: 'onnx-community/dinov3-vitb16-pretrain-lvd1689m-ONNX',
      revision: 'd704d636f7b114347fd2a9d6fecac5e1ef464db3',
      dtype: { webgpu: 'fp32', wasm: 'fp32' },
      downloadMB: { webgpu: 343, wasm: 343 },
      score: { benchmark: 'Oxford-Hard 影像檢索', metric: 'mAP', value: 58.5 },
      measured: { benchmark: 'COCO 物件裁切 KNN（本系統實測，100 個、10 類）', correct: 75, total: 100 },
      released: '2025-08',
      license: 'DINOv3 License（Meta 自訂授權，非 Apache/MIT，使用前請閱讀）',
      sources: [
        { label: 'DINOv3 論文 arXiv:2508.10104（Table 14）', url: 'https://arxiv.org/abs/2508.10104' },
        { label: 'DINOv3 模型卡（各尺寸 Ox.-H 分數）', url: 'https://huggingface.co/facebook/dinov3-vitb16-pretrain-lvd1689m' },
        { label: 'DINOv3 官方 GitHub', url: 'https://github.com/facebookresearch/dinov3' },
        { label: 'DINOv3 授權條款', url: 'https://ai.meta.com/resources/models-and-libraries/dinov3-license' },
        { label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/dinov3-vitb16-pretrain-lvd1689m-ONNX' },
        { label: 'COCO 資料集（實測用的 val2017 照片與標註）', url: 'https://cocodataset.org/' },
      ],
    },
    {
      key: 'dinov3-vitb16-q4',
      capability: 'custom',
      tier: 'light',
      name: 'DINOv3 ViT-B/16（4-bit）',
      variant: '同一個模型的 4-bit 權重版，下載量約六分之一',
      repo: 'onnx-community/dinov3-vitb16-pretrain-lvd1689m-ONNX',
      revision: 'd704d636f7b114347fd2a9d6fecac5e1ef464db3',
      dtype: { webgpu: 'q4', wasm: 'q4' },
      downloadMB: { webgpu: 56, wasm: 56 },
      score: { benchmark: 'Oxford-Hard 影像檢索', metric: 'mAP', value: 58.5 },
      measured: { benchmark: 'COCO 物件裁切 KNN（本系統實測，100 個、10 類）', correct: 77, total: 100 },
      released: '2025-08',
      license: 'DINOv3 License（Meta 自訂授權）',
      sources: [{ label: 'ONNX 權重（Hugging Face）', url: 'https://huggingface.co/onnx-community/dinov3-vitb16-pretrain-lvd1689m-ONNX' }],
    },
  ]);

  /**
   * 評估過、但沒有採用的模型。數字與理由都寫在這裡，畫面上的表格直接引用。
   * 「分數更高」的那些都附上沒有採用的具體原因；查詢日期 2026-11-27。
   */
  const REJECTED = deepFreeze([
    { capability: 'detect', name: 'Co-DINO ViT-L（Objects365 預訓練）', score: 'COCO val AP 65.9／test-dev 66.0', reason: '目前公開權重中 COCO 分數最高（MIT 授權，權重放在 Hugging Face，不必註冊），比 D-FINE-X 高 6.6。但官方只有 PyTorch／MMDetection 版本，需要 mmcv 的 CUDA 自訂運算子（多尺度可變形注意力）；2026-11-27 在 Hugging Face 找不到任何 ONNX 版，ONNX Runtime Web 也沒有這個運算子，無法在瀏覽器執行。想在自己有 NVIDIA 顯示卡的電腦上用 Python 跑最高分的偵測，選它（README 有說明；我沒有實跑）', url: 'https://github.com/Sense-X/Co-DETR' },
    { capability: 'detect', name: 'Co-DINO Swin-L（多種訓練設定）', score: 'COCO val AP 60.0–64.1', reason: '同上：只有 PyTorch／MMDetection 版本，沒有可在瀏覽器執行的 ONNX 檔。64.1 是 Objects365 預訓練版，只用 COCO 訓練的 36 epoch LSJ 版是 60.7', url: 'https://github.com/Sense-X/Co-DETR' },
    { capability: 'detect', name: 'RF-DETR-2XL', score: 'COCO AP 60.1', reason: '比 D-FINE-X 高 0.8，但低於 Co-DINO。權重採 PML 1.0：要先在 Roboflow 註冊並接受平台方案（免費方案即可，第 1、2 條），沒有內建用量追蹤的自架部署要自行記錄並回報用量（第 4 條），商用自架需 Enterprise 方案。瀏覽器能用的檔案只有第三方轉檔，而且誤標為 Apache-2.0。系統不能替你接受第三方條款，所以沒有內建', url: 'https://github.com/roboflow/rf-detr_plus/blob/main/LICENSE' },
    { capability: 'detect', name: 'RF-DETR-L', score: 'COCO AP 56.5', reason: '低於 D-FINE-X（59.3）', url: 'https://arxiv.org/abs/2511.09554' },
    { capability: 'detect', name: 'RF-DETR-M', score: 'COCO AP 54.7', reason: '低於同級的 D-FINE-M（55.1）', url: 'https://github.com/roboflow/rf-detr' },
    { capability: 'detect', name: 'YOLO11-X', score: 'COCO AP 50.9', reason: '分數較低，且為 AGPL-3.0 授權', url: 'https://github.com/roboflow/rf-detr' },
    { capability: 'detect', name: 'COCO-SSD（原本使用）', score: 'COCO mAP 22', reason: '2018 年的 SSD-MobileNet，分數只有 D-FINE-X 的三分之一左右', url: 'https://github.com/tensorflow/models/blob/master/research/object_detection/g3doc/tf1_detection_zoo.md' },
    { capability: 'find', name: 'OWLv2 L/14 ST/FT ensemble', score: 'LVIS APr 42.6（AP 44.6）', reason: '官方 checkpoint 表中稀有類別 APr 低於 ST+FT（44.0）。論文 4.6 節指出 ensemble 能保留較多 LVIS 以外的泛化能力，但官方沒有公布這個釋出版的對應數字，無法用數字證明它更強', url: 'https://github.com/google-research/scenic/tree/main/scenic/projects/owl_vit' },
    { capability: 'find', name: 'Grounding DINO-T', score: 'LVIS minival AP rare 18.1', reason: '稀有類別分數遠低於 OWLv2 L/14（44.0）。注意兩者評測切分不同（minival / val），僅能看出量級差距；更新的 Grounding DINO 1.5／DINO-X 只提供雲端 API', url: 'https://arxiv.org/abs/2303.05499' },
    { capability: 'classify', name: 'CoCa（微調）', score: 'ImageNet Top-1 91.0%', reason: '分數更高，但 Google 沒有釋出權重', url: 'https://arxiv.org/abs/2205.01917' },
    { capability: 'classify', name: 'ViT-G/14 model soups', score: 'ImageNet Top-1 90.94%', reason: '分數更高，但底層的 ViT-G 用 Google 內部的 JFT 資料預訓練，權重沒有公開', url: 'https://arxiv.org/abs/2203.05482' },
    { capability: 'classify', name: 'CoAtNet-7', score: 'ImageNet Top-1 90.88%', reason: '分數更高，但用 JFT-3B 預訓練，權重沒有公開', url: 'https://arxiv.org/abs/2106.04803' },
    { capability: 'classify', name: 'InternImage-G', score: 'ImageNet Top-1 90.1%', reason: '比 EVA-02-L 高 0.1，權重公開；但有 30 億參數（fp32 約 12 GB，超過瀏覽器 WebAssembly 4 GB 的記憶體上限），核心運算 DCNv3 是自訂 CUDA 運算子，ONNX Runtime Web 沒有對應實作，無法在瀏覽器執行', url: 'https://github.com/OpenGVLab/InternImage/tree/master/classification' },
    { capability: 'classify', name: 'BEiT-L/16 512', score: 'ImageNet Top-1 88.6%', reason: '低於 EVA-02-L（90.0%）；而且它的 8-bit 版是 1.9 GB 單一檔案，比 EVA-02-L 的 1.2 GB 還大', url: 'https://github.com/microsoft/unilm/tree/master/beit' },
    { capability: 'classify', name: 'ConvNeXt V2-H', score: 'ImageNet Top-1 88.9%', reason: '低於 EVA-02-L（90.0%）；2026-11 在 Hugging Face 也找不到 ImageNet 版的 ONNX 檔', url: 'https://github.com/facebookresearch/ConvNeXt-V2' },
    { capability: 'classify', name: 'MobileNet v2（原本使用）', score: 'ImageNet Top-1 約 72%', reason: '2018 年的手機用模型，比 EVA-02-L 低約 18 個百分點', url: 'https://arxiv.org/abs/1801.04381' },
    { capability: 'describe', name: 'PE-Core G/14-448（Meta Perception Encoder）', score: 'ImageNet 零樣本 85.4%', reason: '比 SigLIP 2 g/16 高 0.4；但 2026-11 在 Hugging Face 找不到 ONNX 版（只有 PyTorch / timm / MLX），影像加文字約 23.5 億參數，Transformers.js 4.3.2 的原始碼裡也沒有這個模型類型', url: 'https://huggingface.co/facebook/PE-Core-G14-448' },
    { capability: 'describe', name: 'PE-Core L/14-336', score: 'ImageNet 零樣本 83.5%', reason: '有 ONNX 版（onnx-community），但分數低於 SigLIP 2 g/16（85.0%），而且 Transformers.js 4.3.2 不支援這個模型類型', url: 'https://huggingface.co/onnx-community/PE-Core-L14-336-ONNX' },
    { capability: 'describe', name: 'SigLIP 2 So400m/16-512', score: 'ImageNet 零樣本 84.3%', reason: '低於 g/16（85.0%）', url: 'https://arxiv.org/abs/2502.14786' },
    { capability: 'describe', name: 'OpenAI CLIP L/14', score: 'ImageNet 零樣本 75.5%', reason: '同論文表格中明顯較低，且只支援英文', url: 'https://arxiv.org/abs/2502.14786' },
    { capability: 'custom', name: 'DINOv3 ViT-7B/16', score: 'Oxford-Hard 72.8', reason: '同一張分數表中最高（比 ViT-B 高 14.3），權重公開、授權相同；但有 67 億參數，Hugging Face 上唯一的 ONNX 檔是第三方匯出的 13.4 GB（半精度），遠超過瀏覽器能載入的大小（WebAssembly 最多 4 GB），也沒有更小的量化 ONNX 版', url: 'https://huggingface.co/facebook/dinov3-vit7b16-pretrain-lvd1689m' },
    { capability: 'custom', name: 'DINOv3 ViT-H+/16', score: 'Oxford-Hard 64.5', reason: '論文分數較高，但那是 fp32 的成績；fp32 檔 3.4 GB，瀏覽器跑不動。4-bit 版（531 MB）在自訂辨識的實際用法上的實測沒有跑完（每個裁切超過 1 分鐘）；比它小、沒有量化的 ViT-L 已經輸給 ViT-B（65 對 75，見 README「精度實測」），每張影像的運算量又約是 ViT-B 的 10 倍', url: 'https://huggingface.co/onnx-community/dinov3-vith16plus-pretrain-lvd1689m-ONNX' },
    { capability: 'custom', name: 'DINOv3 ViT-L/16', score: 'Oxford-Hard 63.1', reason: '檢索分數比 ViT-B 高，原始精度檔（1.2 GB）瀏覽器也跑得動；但在自訂辨識的實際用法實測，同一批 100 個裁切 ViT-L fp32 答對 65 個、ViT-B fp32 答對 75 個（K=1、3、5、10 與類中心法都是 ViT-B 較高；配對檢定 p = 0.03），而且下載量是 3.5 倍', url: 'https://huggingface.co/onnx-community/dinov3-vitl16-pretrain-lvd1689m-ONNX' },
    { capability: 'custom', name: 'DINOv2 ViT-L/14', score: 'Oxford-Hard 55.7', reason: '低於 DINOv3（論文 Table 14 的同一欄）', url: 'https://arxiv.org/abs/2508.10104' },
    { capability: 'custom', name: 'SigLIP 2 L', score: 'Oxford-Hard 21.4', reason: '擅長配對文字，但「找相似圖片」的能力遠低於 DINOv3（同一欄 ViT-B 是 58.5）', url: 'https://arxiv.org/abs/2508.10104' },
    { capability: 'custom', name: 'MobileNet 特徵（原本使用）', score: '無對應評測', reason: '已被 DINOv3 取代。自訂辨識靠「找最相似的樣本」，DINOv3 在影像檢索（Oxford-Hard）明顯領先；但它不是每一項都第一：全域分類（IN-ReaL 線性評估）DINOv3 H+ 與 SigLIP 2 So400m 同為 90.3（DINOv3 論文 Table 14）', url: 'https://arxiv.org/abs/2508.10104' },
    { capability: 'all', name: 'Google Cloud Vision / Gemini API', score: '未公布 COCO 等標準評測分數', reason: '影像必須上傳到雲端、需要 API 金鑰與帳單設定；也沒有同一把尺可以證明比上面的模型強', url: 'https://cloud.google.com/vision' },
  ]);

  const PLATFORM_SOURCES = deepFreeze([
    { label: 'Transformers.js 官方文件', url: 'https://huggingface.co/docs/transformers.js' },
    { label: 'Transformers.js v4 發布說明', url: 'https://huggingface.co/blog/transformersjs-v4' },
    { label: 'ONNX Runtime Web', url: 'https://onnxruntime.ai/docs/tutorials/web/' },
    { label: 'WebGPU（MDN）', url: 'https://developer.mozilla.org/zh-TW/docs/Web/API/WebGPU_API' },
    { label: 'Subresource Integrity（MDN）', url: 'https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity' },
    { label: 'COCO 資料集', url: 'https://cocodataset.org/' },
    { label: 'Objects365 資料集', url: 'https://www.objects365.org/' },
  ]);

  function findCapability(id) {
    return CAPABILITIES.find((c) => c.id === id) || null;
  }

  function modelsFor(capability) {
    return MODELS.filter((m) => m.capability === capability);
  }

  /**
   * 這台裝置是不是「資源有限」：手機、平板，或瀏覽器回報記憶體 4 GB 以下。
   * 這類裝置的瀏覽器分頁能用的記憶體少，最強版（最大 2.2 GB）很可能讓分頁當掉，所以預設改用輕量版。
   * 判斷依序看：瀏覽器自己回報的行動版（userAgentData.mobile，Chrome / Edge）、User-Agent 字串、
   * iPadOS（Safari 預設偽裝成 Mac，只能靠觸控點數分辨）、記憶體（navigator.deviceMemory，只有 Chrome / Edge 提供）。
   * @param {{ uaMobile?: boolean, userAgent?: string, maxTouchPoints?: number, deviceMemory?: number }} [env]
   * @returns {boolean}
   */
  function isConstrainedDevice({ uaMobile, userAgent = '', maxTouchPoints = 0, deviceMemory } = {}) {
    if (uaMobile === true || MOBILE_UA.test(userAgent)) {
      return true;
    }
    if (/Macintosh/.test(userAgent) && maxTouchPoints > 1) {
      return true;
    }
    // Android Chrome 的「電腦版網站」偽裝成 Linux 桌機，只剩觸控點數可分辨；觸控 Chromebook（CrOS）是電腦，不算
    if (/Linux/.test(userAgent) && !/CrOS/.test(userAgent) && maxTouchPoints > 1) {
      return true;
    }
    // navigator.deviceMemory 只在 https 或 localhost 提供，而且 Chrome 會四捨五入、最多回報 8
    return Number.isFinite(deviceMemory) && deviceMemory <= LOW_MEMORY_GB;
  }

  /**
   * iPhone 與 iPad（不論 Safari 或 Chrome，iOS 上的瀏覽器底層都是 WebKit）。
   * iOS 給每個分頁的記憶體比電腦少很多，超過就直接把分頁關掉重新載入，網頁收不到錯誤；
   * 實測在 iPhone 的 Chrome 上用顯示卡（WebGPU）載入 fp32 模型後，按按鈕或開攝影機頁面就會重新載入。
   * 所以這類裝置一律用 CPU：模型改用 8-bit／4-bit，檔案小很多（D-FINE 的 8-bit 準確率實測與 fp32 相同）。
   * @param {{ userAgent?: string, maxTouchPoints?: number }} [env]
   * @returns {boolean}
   */
  function isAppleMobile({ userAgent = '', maxTouchPoints = 0 } = {}) {
    // iPadOS 的 Safari 預設偽裝成 Mac，只能靠觸控點數分辨
    return APPLE_MOBILE_UA.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  }

  /**
   * 下載確認框的語氣：CPU 很慢的提醒，或資源有限的裝置選了最強版時，用警示色（'warn'）。
   * @param {{ cpuWarning: string, model: object, constrained: boolean }} state
   * @returns {'warn'|''}
   */
  function gateTone({ cpuWarning, model, constrained }) {
    return cpuWarning || (constrained && model.tier === 'best') ? 'warn' : '';
  }

  /**
   * @param {string} capability
   * @param {{ constrained?: boolean, appleMobile?: boolean, mobileGpu?: boolean }} [options]
   *   constrained／appleMobile：手機、平板或記憶體少的電腦——有手機版的能力用手機版（mobileGpu：可以用顯示卡時
   *   用給顯示卡的那個，否則用給 CPU 的那個），沒有手機版的能力用輕量版
   * @returns {object} 該能力的預設模型
   */
  function defaultModel(capability, { constrained = false, appleMobile = false, mobileGpu = false } = {}) {
    const limited = constrained || appleMobile;
    if (limited) {
      const wanted = mobileGpu ? 'webgpu' : 'wasm';
      const mobile = modelsFor(capability).find((m) => m.tier === 'mobile' && m.mobileDevice === wanted);
      if (mobile) {
        return mobile;
      }
    }
    const tier = limited ? 'light' : 'best';
    const found = modelsFor(capability).find((m) => m.tier === tier);
    if (!found) {
      throw new Error(`找不到「${capability}」的模型設定`);
    }
    return found;
  }

  /**
   * 確認框裡給資源有限裝置的說明；一般電腦回傳空字串。
   * @param {object} model 這次要下載的模型
   * @param {boolean} constrained
   * @param {{ bestAvailable?: boolean }} [options] bestAvailable：同一模式的最強版在這台裝置上能不能選（iPhone 上太大的不能選）
   * @returns {string}
   */
  function deviceNoteText(model, constrained, { bestAvailable = true } = {}) {
    if (!constrained) {
      return '';
    }
    if (model.tier === 'mobile') {
      return '這是計算量小很多的手機版，攝影機畫面的框框更新得比較快；需要更準時可以在「模型」選單改用輕量版（會慢很多）。';
    }
    if (model.tier === 'light' && !bestAvailable) {
      return '這台裝置是手機或平板，所以用輕量版（這個模式的最強版在 iPhone／iPad 上記憶體不夠，不能選）。';
    }
    if (model.tier === 'light') {
      return '這台裝置看起來是手機、平板或記憶體較少的電腦，所以預設用輕量版；需要時可以在「模型」選單改用最強版。';
    }
    return '注意：這台裝置看起來是手機、平板或記憶體較少的電腦，最強版可能超過瀏覽器能用的記憶體，載入失敗或分頁重新整理時請改用輕量版。';
  }

  function findModel(key) {
    const found = MODELS.find((m) => m.key === key);
    if (!found) {
      throw new Error(`未知的模型：${key}`);
    }
    return found;
  }

  function normalizeDevice(device) {
    return DEVICES.includes(device) ? device : 'wasm';
  }

  function dtypeFor(model, device) {
    return model.dtype[normalizeDevice(device)];
  }

  /** SigLIP 2 的文字模型可以用不同精度；其他模型與 dtypeFor 相同。 */
  function textDtypeFor(model, device) {
    return model.textDtype ? model.textDtype[normalizeDevice(device)] : dtypeFor(model, device);
  }

  /** 規格列上的精度說明，例如「q4」或「影像 q4／文字 fp16」。 */
  function precisionText(model, device) {
    return model.textDtype ? `影像 ${dtypeFor(model, device)}／文字 ${textDtypeFor(model, device)}` : dtypeFor(model, device);
  }

  function downloadMB(model, device) {
    return model.downloadMB[normalizeDevice(device)];
  }

  function needsConsent(model, device) {
    return downloadMB(model, device) > CONSENT_LIMIT_MB;
  }

  /** @param {string} dtype @returns {boolean} 這種權重格式在顯示卡上需要 shader-f16 */
  function needsShaderF16(dtype) {
    return F16_DTYPES.includes(dtype);
  }

  /**
   * 這個模型在這台電腦上用哪個裝置：每個模型各自決定，不會因為顯示卡缺一個功能就整台改用 CPU。
   * iPhone／iPad（appleMobile）上只有標明給顯示卡用的手機版（mobileDevice: 'webgpu'）能用顯示卡，
   * 其他模型一律用 CPU——用顯示卡跑較大的 fp32 模型會超過 iOS 給分頁的記憶體，分頁會被系統關掉重開。
   * @param {object} model
   * @param {'none'|'webgpu'|'webgpu-f16'} gpu
   * @param {{ appleMobile?: boolean }} [options]
   * @returns {'webgpu'|'wasm'}
   */
  function deviceFor(model, gpu, { appleMobile = false } = {}) {
    if (appleMobile && model.mobileDevice !== 'webgpu') {
      return 'wasm';
    }
    if (gpu === 'webgpu-f16') {
      return 'webgpu';
    }
    if (gpu === 'webgpu' && !needsShaderF16(model.dtype.webgpu) && !needsShaderF16(textDtypeFor(model, 'webgpu'))) {
      return 'webgpu';
    }
    return 'wasm';
  }

  /** @param {number} mb */
  function formatSize(mb) {
    if (!Number.isFinite(mb) || mb < 0) {
      return '—';
    }
    return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
  }

  /** @param {{ metric: string, value: number, unit?: string } | null} score */
  function formatScore(score) {
    if (!score) {
      return '官方未公布';
    }
    return `${score.metric} ${score.value.toFixed(1)}${score.unit || ''}`;
  }

  /** @param {{ benchmark: string, correct: number, total: number } | undefined} measured 本系統的實測（沒有就回傳空字串） */
  function formatMeasured(measured) {
    if (!measured || !Number.isInteger(measured.correct) || !Number.isInteger(measured.total) || measured.total <= 0) {
      return '';
    }
    return `${measured.benchmark}　${measured.correct}/${measured.total}`;
  }

  function rejectedFor(capability) {
    return REJECTED.filter((r) => r.capability === capability || r.capability === 'all');
  }

  /** CPU 模式下的大型模型：載入與每張影像的推論都可能要數十秒到數分鐘。 */
  function isSlowOnCpu(model, device) {
    return normalizeDevice(device) === 'wasm' && downloadMB(model, 'wasm') >= SLOW_ON_CPU_MB;
  }

  /**
   * iPhone／iPad 一律用 CPU（見 isAppleMobile），CPU 版 400 MB 以上的最強版（例如 1.2 GB、2.2 GB）
   * 一定超過 iOS 給分頁的記憶體，所以在選單裡設成不能選。輕量版是那個能力唯一的選擇，一律保留；
   * 太大的輕量版（SigLIP 2 B/16 的多語言詞彙表讓 CPU 版也要 906 MB）在下載確認框另外警告（appleMobileWarningText）。
   * @param {object} model
   * @returns {boolean}
   */
  function isBlockedOnAppleMobile(model) {
    return model.tier !== 'light' && isSlowOnCpu(model, 'wasm');
  }

  /** iPhone／iPad 上下載 400 MB 以上模型前的提醒（取代寫給電腦看的 cpuWarningText）。 */
  function appleMobileWarningText() {
    return (
      '注意：iPhone／iPad 一律用 CPU 執行，這個模型很大，可能超過 iOS 給每個分頁的記憶體，' +
      '載入或辨識時網頁可能會自己重新整理；第一次建立和每張影像也可能要好幾分鐘。'
    );
  }

  /**
   * 狀態列上的 CPU 執行方式，例如「CPU · 背景執行 · 4 執行緒」。
   * @param {{ background: boolean, threads: number|null }} runtime
   * @returns {string}
   */
  function cpuRuntimeText({ background, threads }) {
    const where = background ? '背景執行' : '前景執行，計算時畫面會停住';
    const count = Number.isInteger(threads) && threads > 0 ? ` · ${threads} 執行緒` : '';
    return `CPU · ${where}${count}`;
  }

  /**
   * 確認框裡給 CPU 模式大型模型的提醒。數字是實測的量級（見 README「驗證」）。
   * gpu 不是 'none' 時，代表顯示卡可用、只是不支援這個模型需要的 shader-f16。
   * @param {{ background: boolean, fromFile: boolean, gpu?: string }} runtime
   * @returns {string}
   */
  function cpuWarningText({ background, fromFile, gpu = 'none' }) {
    const why =
      gpu === 'none'
        ? '這台電腦的瀏覽器沒有可用的顯示卡加速（WebGPU）'
        : '這台電腦的顯示卡不支援這個模型需要的半精度運算（shader-f16）';
    const base = `注意：${why}，這個模型改用 CPU 執行：第一次建立可能要好幾分鐘，每張影像也可能要好幾分鐘（實測 EVA-02-L 用 4 個執行緒約 3 分鐘）。`;
    if (background) {
      return `${base}運算在背景執行，畫面和按鈕不會卡住，但攝影機畫面要隔很久才會更新一次結果。`;
    }
    if (gpu !== 'none') {
      return `${base}其他模型仍用顯示卡，所以這個模型只能在前景執行，計算時整個頁面會停住。建議改用輕量版。`;
    }
    const opened = fromFile ? '目前是直接開啟 index.html，' : '';
    return `${base}${opened}運算只能在前景執行，計算時整個頁面會停住，瀏覽器可能顯示「網頁沒有回應」。建議改用 start.bat 開啟，或改用輕量版。`;
  }

  /**
   * 要載入 nextKey 時，哪些已載入的模型可以留著、哪些要先釋放。
   * 保留順序依「最近使用」：最多 maxResident 個；在 CPU（WASM）上執行的模型總下載量另不得超過 WASM_BUDGET_MB。
   * @param {string[]} residentKeys 目前留在記憶體的模型，最近使用的在前
   * @param {string} nextKey 接下來要用的模型
   * @param {string | ((key: string) => string)} devices 每個模型的裝置；傳字串代表全部相同
   * @param {number} [maxResident] 最多留幾個（含 nextKey）；手機用 CONSTRAINED_MAX_RESIDENT
   * @returns {{ keep: string[], evict: string[] }} keep 的第一個一定是 nextKey
   */
  function evictionPlan(residentKeys, nextKey, devices, maxResident = MAX_RESIDENT) {
    if (!Number.isInteger(maxResident) || maxResident < 1) {
      throw new RangeError('同時留在記憶體的模型數上限必須是正整數');
    }
    const deviceOf = typeof devices === 'function' ? devices : () => devices;
    const wasmMB = (key) => (normalizeDevice(deviceOf(key)) === 'wasm' ? downloadMB(findModel(key), 'wasm') : 0);
    const others = residentKeys.filter((k) => k !== nextKey);
    const isExclusive = (key) => downloadMB(findModel(key), deviceOf(key)) >= EXCLUSIVE_MB;
    if (isExclusive(nextKey)) {
      return { keep: [nextKey], evict: others };
    }
    const initial = { keep: [nextKey], evict: [], usedMB: wasmMB(nextKey) };
    const plan = others.reduce((acc, key) => {
      const size = wasmMB(key);
      const fits = acc.keep.length < maxResident && (size === 0 || acc.usedMB + size <= WASM_BUDGET_MB);
      return fits
        ? { keep: [...acc.keep, key], evict: acc.evict, usedMB: acc.usedMB + size }
        : { keep: acc.keep, evict: [...acc.evict, key], usedMB: acc.usedMB };
    }, initial);
    return { keep: plan.keep, evict: plan.evict };
  }

  return Object.freeze({
    CONSENT_LIMIT_MB,
    MAX_RESIDENT,
    CONSTRAINED_MAX_RESIDENT,
    WASM_BUDGET_MB,
    SLOW_ON_CPU_MB,
    EXCLUSIVE_MB,
    LOW_MEMORY_GB,
    GPU_LEVELS,
    RUNTIME,
    CAPABILITIES,
    MODELS,
    REJECTED,
    PLATFORM_SOURCES,
    findCapability,
    modelsFor,
    isConstrainedDevice,
    isAppleMobile,
    isBlockedOnAppleMobile,
    appleMobileWarningText,
    defaultModel,
    deviceNoteText,
    gateTone,
    findModel,
    dtypeFor,
    textDtypeFor,
    precisionText,
    downloadMB,
    needsConsent,
    needsShaderF16,
    deviceFor,
    formatSize,
    formatScore,
    formatMeasured,
    rejectedFor,
    isSlowOnCpu,
    cpuRuntimeText,
    cpuWarningText,
    evictionPlan,
  });
});
