'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../js/core/catalog');

test('每一項能力都恰好有一個預設（最強）模型與一個輕量模型；只有物件偵測另有兩個手機版與 80 類的替代版', () => {
  catalog.CAPABILITIES.forEach((cap) => {
    const tiers = catalog.modelsFor(cap.id).map((m) => m.tier);
    assert.equal(tiers.filter((t) => t === 'best').length, 1, cap.id);
    assert.equal(tiers.filter((t) => t === 'light').length, 1, cap.id);
    const mobile = catalog.modelsFor(cap.id).filter((m) => m.tier === 'mobile');
    const alt = catalog.modelsFor(cap.id).filter((m) => m.tier === 'alt');
    const own = catalog.modelsFor(cap.id).filter((m) => m.tier === 'own');
    if (cap.id === 'detect') {
      assert.deepEqual(mobile.map((m) => m.mobileDevice).sort(), ['wasm', 'webgpu']);
      assert.ok(alt.length > 0);
      alt.forEach((m) => assert.equal(m.classes, 80, m.key));
      assert.equal(own.length, 1);
    } else {
      assert.equal(mobile.length, 0, cap.id);
      assert.equal(alt.length, 0, cap.id);
      assert.equal(own.length, 0, cap.id);
    }
  });
});

test('物件偵測預設用認得 365 類的 Objects365 版；每個偵測模型都標明認得幾類', () => {
  assert.equal(catalog.defaultModel('detect').classes, 365);
  assert.equal(catalog.defaultModel('detect', { constrained: true, mobileGpu: true }).classes, 365);
  assert.equal(catalog.modelsFor('detect').find((m) => m.tier === 'light').classes, 365);
  catalog.modelsFor('detect')
    .filter((m) => m.tier !== 'own')
    .forEach((m) => {
      assert.ok([80, 365].includes(m.classes), m.key);
      assert.match(m.name, new RegExp(`${m.classes} 類`), m.key);
      assert.equal(m.score.benchmark, m.classes === 365 ? 'Objects365 val' : 'COCO val2017', m.key);
    });
});

test('自己從零訓練的偵測模型：放在網站自己的 models/ 資料夾，30 類，分數是本系統實測，不會被當成任何裝置的預設', () => {
  const own = catalog.modelsFor('detect').find((m) => m.tier === 'own');
  assert.equal(own.local, true);
  assert.match(own.repo, /^own-detector-v\d+$/);
  assert.equal(own.classes, 30);
  assert.match(own.name, /30 類/);
  assert.match(own.score.benchmark, /Open Images/);
  assert.ok(own.threshold > 0 && own.threshold < 1);
  // 圖片與暫停的畫面用訓練時的大小 416，不用 D-FINE 的 640
  assert.equal(own.fullSide, 416);
  assert.equal(own.fullSide % 32, 0);
  [{}, { constrained: true }, { constrained: true, mobileGpu: true }, { appleMobile: true }].forEach((profile) => {
    assert.notEqual(catalog.defaultModel('detect', profile).key, own.key, JSON.stringify(profile));
  });
});

test('手機版比輕量版更小：下載量較少；同一個評測基準上的公開分數也較低（照實標示準確率的代價）', () => {
  const light = catalog.modelsFor('detect').find((m) => m.tier === 'light');
  catalog.modelsFor('detect')
    .filter((m) => m.tier === 'mobile')
    .forEach((m) => {
      ['webgpu', 'wasm'].forEach((device) => assert.ok(catalog.downloadMB(m, device) < catalog.downloadMB(light, device), `${m.key} ${device}`));
      if (m.score.benchmark === light.score.benchmark) {
        assert.equal(m.score.metric, light.score.metric);
        assert.ok(m.score.value < light.score.value, m.key);
      }
    });
});

test('預設模型的公開分數不低於同能力的輕量模型', () => {
  catalog.CAPABILITIES.forEach((cap) => {
    const best = catalog.defaultModel(cap.id);
    const light = catalog.modelsFor(cap.id).find((m) => m.tier === 'light');
    if (best.score && light.score) {
      assert.equal(best.score.metric, light.score.metric, cap.id);
      assert.ok(best.score.value >= light.score.value, cap.id);
    }
  });
});

test('每個模型都有來源網址、授權、兩種裝置的精度與下載量', () => {
  catalog.MODELS.forEach((m) => {
    assert.ok(m.sources.length > 0, m.key);
    m.sources.forEach((s) => assert.match(s.url, /^https:\/\//, m.key));
    assert.ok(m.license, m.key);
    ['webgpu', 'wasm'].forEach((device) => {
      assert.match(catalog.dtypeFor(m, device), /^(fp32|fp16|q8|q4|q4f16)$/, m.key);
      assert.ok(catalog.downloadMB(m, device) > 0, m.key);
    });
  });
});

test('每個模型都固定在 Hugging Face 的某個 commit，不會在背後換成沒驗證過的檔案；網站自己的模型用帶版本的資料夾名稱', () => {
  catalog.MODELS.forEach((m) => {
    if (m.local) {
      assert.equal(m.revision, undefined, m.key);
      assert.match(m.repo, /-v\d+$/, m.key);
    } else {
      assert.match(m.revision, /^[0-9a-f]{40}$/, m.key);
    }
  });
});

test('從 CDN 執行的程式檔都固定版本並附 SHA-384（SRI）', () => {
  const { library, ortFactory, ortWasm, ortVersion } = catalog.RUNTIME;
  [library, ortFactory, ortWasm].forEach((asset) => {
    assert.match(asset.url, /^https:\/\/cdn\.jsdelivr\.net\/npm\/[@\w/.-]+@\d+\.\d+\.\d+[\w.-]*\/dist\/[\w.-]+$/, asset.name);
    assert.match(asset.integrity, /^sha384-[A-Za-z0-9+/]{64}$/, asset.name);
    assert.ok(asset.type, asset.name);
  });
  // ONNX Runtime 的 .mjs 與 .wasm 必須是函式庫內建的同一版
  [ortFactory, ortWasm].forEach((asset) => assert.ok(asset.url.includes(`onnxruntime-web@${ortVersion}/`), asset.name));
  assert.equal(ortWasm.type, 'application/wasm');
});

test('deviceFor：每個模型各自決定裝置，顯示卡缺 shader-f16 時只有半精度模型改用 CPU', () => {
  const owl = catalog.findModel('owlv2-l14-stft'); // 顯示卡用 fp16
  const dfine = catalog.findModel('dfine-x-obj2coco'); // 顯示卡用 fp32
  const siglip = catalog.findModel('siglip2-g16-384'); // 影像 q4，文字在顯示卡上用 fp16
  const eva = catalog.findModel('eva02-l14-448'); // fp32
  assert.equal(catalog.deviceFor(owl, 'webgpu-f16'), 'webgpu');
  assert.equal(catalog.deviceFor(owl, 'webgpu'), 'wasm');
  assert.equal(catalog.deviceFor(dfine, 'webgpu'), 'webgpu');
  assert.equal(catalog.deviceFor(siglip, 'webgpu'), 'wasm'); // 文字模型需要 shader-f16
  assert.equal(catalog.deviceFor(siglip, 'webgpu-f16'), 'webgpu');
  assert.equal(catalog.deviceFor(eva, 'webgpu'), 'webgpu');
  [owl, dfine, siglip].forEach((m) => assert.equal(catalog.deviceFor(m, 'none'), 'wasm', m.key));
  assert.equal(catalog.needsShaderF16('q4f16'), true);
  assert.equal(catalog.needsShaderF16('q4'), false);
});

test('實測會變差的精度不用：SigLIP 2 不用 8-bit 與 q4f16，自訂辨識的預設用原始精度', () => {
  // 實測：SigLIP 2 B/16 8-bit 在 80 類零樣本 Top-1 由 61/100 掉到 36/100；q4f16 有把貓排成「汽車」的報告
  catalog.modelsFor('describe').forEach((m) => {
    ['webgpu', 'wasm'].forEach((device) => {
      assert.ok(!['q8', 'q4f16', 'fp16'].includes(catalog.dtypeFor(m, device)), `${m.key} ${device}`);
    });
  });
  // 文字模型：顯示卡 fp16（4-bit 在 WebGPU 上建立失敗）、CPU 4-bit（B/16 實測與 fp32 同為 61/100）
  catalog.modelsFor('describe').forEach((m) => {
    assert.equal(catalog.textDtypeFor(m, 'webgpu'), 'fp16', m.key);
    assert.equal(catalog.textDtypeFor(m, 'wasm'), 'q4', m.key);
  });
  assert.equal(catalog.precisionText(catalog.findModel('siglip2-g16-384'), 'webgpu'), '影像 q4／文字 fp16');
  assert.equal(catalog.precisionText(catalog.findModel('dfine-x-obj2coco'), 'wasm'), 'q8');
  const custom = catalog.defaultModel('custom');
  assert.equal(catalog.dtypeFor(custom, 'webgpu'), 'fp32');
  assert.equal(catalog.dtypeFor(custom, 'wasm'), 'fp32');
});

test('本系統實測的數字格式正確；同一能力的預設與輕量版用同一個實測項目比較', () => {
  // 自訂辨識：ViT-B fp32 75/100、4-bit 77/100，配對檢定 p = 0.75，視為相同；同分時預設用沒有量化的檔案
  catalog.CAPABILITIES.forEach((cap) => {
    const [best, light] = ['best', 'light'].map((tier) => catalog.modelsFor(cap.id).find((m) => m.tier === tier));
    if (best.measured && light.measured) {
      assert.equal(best.measured.benchmark, light.measured.benchmark, cap.id);
    }
  });
  catalog.MODELS.filter((m) => m.measured).forEach((m) => {
    assert.ok(m.measured.correct > 0 && m.measured.correct <= m.measured.total, m.key);
    assert.match(catalog.formatMeasured(m.measured), /\d+\/\d+$/, m.key);
  });
  assert.equal(catalog.formatMeasured(undefined), '');
});

test('模型代號不重複', () => {
  const keys = catalog.MODELS.map((m) => m.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('被淘汰的模型都附理由與來源，且對應到存在的能力', () => {
  const ids = new Set([...catalog.CAPABILITIES.map((c) => c.id), 'all']);
  catalog.REJECTED.forEach((r) => {
    assert.ok(ids.has(r.capability), r.name);
    assert.ok(r.reason.length > 5, r.name);
    assert.match(r.url, /^https:\/\//, r.name);
  });
});

test('needsConsent：超過門檻的下載要先詢問；未知裝置視為 wasm', () => {
  const small = catalog.findModel('dfine-m-obj2coco');
  const big = catalog.findModel('eva02-l14-448');
  assert.equal(catalog.needsConsent(small, 'webgpu'), false);
  assert.equal(catalog.needsConsent(big, 'webgpu'), true);
  assert.equal(catalog.dtypeFor(small, 'webgl'), 'q8');
});

test('直接執行 ONNX 的模型（raw）設定完整，且固定在某個 commit', () => {
  const raws = catalog.MODELS.filter((m) => m.raw);
  assert.ok(raws.length > 0);
  raws.forEach((m) => {
    assert.match(m.revision, /^[0-9a-f]{40}$/, m.key);
    assert.match(m.raw.labelsRevision, /^[0-9a-f]{40}$/, m.key);
    ['file', 'input', 'output', 'labelsFrom'].forEach((field) => assert.ok(m.raw[field], `${m.key}.${field}`));
    assert.ok(Number.isInteger(m.raw.size) && m.raw.size > 0, m.key);
  });
});

test('分數低於某個預設模型的同類模型，不會被誤標成最強', () => {
  catalog.REJECTED.filter((r) => r.capability !== 'all').forEach((r) => {
    const best = catalog.defaultModel(r.capability);
    assert.notEqual(r.name, best.name, r.name);
  });
});

test('evictionPlan：最多留兩個模型，最近用過的優先', () => {
  const plan = catalog.evictionPlan(['dfine-m-obj2coco', 'owlv2-b16-ensemble'], 'dinov3-vitb16', 'webgpu');
  assert.deepEqual(plan.keep, ['dinov3-vitb16', 'dfine-m-obj2coco']);
  assert.deepEqual(plan.evict, ['owlv2-b16-ensemble']);
});

test('evictionPlan：CPU 模式下兩個大型模型不會同時留在 WASM 記憶體', () => {
  // EVA-02-L（1246 MB）還在 WASM 記憶體時，再載入 1.9 GB 的模型實測會配置失敗
  const plan = catalog.evictionPlan(['eva02-l14-448'], 'siglip2-g16-384', 'wasm');
  assert.deepEqual(plan.keep, ['siglip2-g16-384']);
  assert.deepEqual(plan.evict, ['eva02-l14-448']);
  // 顯示卡模式一般只受數量限制
  assert.deepEqual(catalog.evictionPlan(['eva02-l14-448'], 'dinov3-vitb16', 'webgpu').evict, []);
  // 但 1.5 GB 以上的模型不論裝置都獨占：瀏覽器實測 SigLIP 2 g/16 在另一個模型還在時建立失敗（std::bad_alloc）
  assert.deepEqual(catalog.evictionPlan(['dinov3-vitb16', 'dfine-x-obj2coco'], 'siglip2-g16-384', 'webgpu'), { keep: ['siglip2-g16-384'], evict: ['dinov3-vitb16', 'dfine-x-obj2coco'] });
  // 小模型可以和大型模型並存；本身就超過上限的模型（SigLIP 2 g/16，2.2 GB）載入時其他模型全部先釋放
  assert.deepEqual(catalog.evictionPlan(['dfine-x-obj2coco'], 'dinov3-vitb16', 'wasm').keep, ['dinov3-vitb16', 'dfine-x-obj2coco']);
  assert.deepEqual(catalog.evictionPlan(['dfine-x-obj2coco'], 'siglip2-g16-384', 'wasm').evict, ['dfine-x-obj2coco']);
});

test('evictionPlan：各模型裝置不同時，只有在 CPU 上的模型計入 WASM 記憶體', () => {
  // 顯示卡不支援 shader-f16：OWLv2（fp16）改用 CPU，EVA-02-L 仍在顯示卡
  const devices = (key) => catalog.deviceFor(catalog.findModel(key), 'webgpu');
  const plan = catalog.evictionPlan(['eva02-l14-448'], 'owlv2-l14-stft', devices);
  assert.deepEqual(plan.keep, ['owlv2-l14-stft', 'eva02-l14-448']);
  assert.deepEqual(plan.evict, []);
});

test('evictionPlan：已在清單中的模型不會重複，也不會被自己擠掉', () => {
  const plan = catalog.evictionPlan(['eva02-l14-448', 'dfine-x-obj2coco'], 'eva02-l14-448', 'wasm');
  assert.deepEqual(plan.keep, ['eva02-l14-448', 'dfine-x-obj2coco']);
  assert.deepEqual(plan.evict, []);
});

test('isSlowOnCpu：只有 CPU 模式下的大型模型才提醒', () => {
  assert.equal(catalog.isSlowOnCpu(catalog.findModel('siglip2-g16-384'), 'wasm'), true);
  assert.equal(catalog.isSlowOnCpu(catalog.findModel('siglip2-g16-384'), 'webgpu'), false);
  assert.equal(catalog.isSlowOnCpu(catalog.findModel('dfine-x-obj2coco'), 'wasm'), false);
});

test('findModel / defaultModel 遇到未知代號時丟出錯誤', () => {
  assert.throws(() => catalog.findModel('nope'), /未知/);
  assert.throws(() => catalog.defaultModel('nope'), /找不到/);
});

test('formatSize 與 formatScore 的顯示格式', () => {
  assert.equal(catalog.formatSize(126), '126 MB');
  assert.equal(catalog.formatSize(1489), '1.5 GB');
  assert.equal(catalog.formatSize(Number.NaN), '—');
  assert.equal(catalog.formatScore({ metric: 'AP', value: 59.3 }), 'AP 59.3');
  assert.equal(catalog.formatScore({ metric: 'Top-1', value: 88.6, unit: '%' }), 'Top-1 88.6%');
  assert.equal(catalog.formatScore(null), '官方未公布');
});

test('目錄資料不可被修改', () => {
  assert.ok(Object.isFrozen(catalog.MODELS));
  assert.ok(Object.isFrozen(catalog.MODELS[0].score));
  assert.ok(Object.isFrozen(catalog.REJECTED[0]));
});

test('顯示卡模式不使用實測壞掉的精度：D-FINE 不用 fp16 / q4f16，ConvNeXt V2 不用 fp16', () => {
  // headless Edge 158 實測：D-FINE fp16 / q4f16 在 WebGPU 上偵測不到任何物件；ConvNeXt V2 fp16 輸出 NaN
  catalog.modelsFor('detect').forEach((m) => {
    assert.equal(catalog.dtypeFor(m, 'webgpu'), 'fp32', m.key);
  });
  assert.notEqual(catalog.dtypeFor(catalog.findModel('convnextv2-l-384'), 'webgpu'), 'fp16');
});

test('DINOv3 在顯示卡與 CPU 用同一種精度，匯出的自訂模型換電腦也能沿用', () => {
  catalog.modelsFor('custom').forEach((m) => {
    assert.equal(catalog.dtypeFor(m, 'webgpu'), catalog.dtypeFor(m, 'wasm'), m.key);
  });
});

test('未採用清單列出分數更高、但不能在瀏覽器用的模型，並寫明原因', () => {
  const names = catalog.REJECTED.map((r) => r.name);
  [
    'Co-DINO ViT-L（Objects365 預訓練）',
    'RF-DETR-2XL',
    'InternImage-G',
    'CoCa（微調）',
    'PE-Core G/14-448（Meta Perception Encoder）',
    'DINOv3 ViT-7B/16',
    'DINOv3 ViT-H+/16',
  ].forEach((name) => {
    assert.ok(names.includes(name), name);
  });
  catalog.REJECTED.forEach((r) => {
    assert.ok(r.reason.length > 0 && /^https:\/\//.test(r.url), r.name);
  });
  // 不再宣稱 DINOv3「每一項都最強」
  assert.ok(!catalog.REJECTED.some((r) => r.reason.includes('目前公開評測中最強')));
});

test('cpuRuntimeText：寫清楚是背景或前景執行，以及執行緒數', () => {
  assert.equal(catalog.cpuRuntimeText({ background: true, threads: 4 }), 'CPU · 背景執行 · 4 執行緒');
  assert.equal(catalog.cpuRuntimeText({ background: false, threads: 1 }), 'CPU · 前景執行，計算時畫面會停住 · 1 執行緒');
  assert.equal(catalog.cpuRuntimeText({ background: true, threads: null }), 'CPU · 背景執行');
});

test('cpuWarningText：前景執行時明說畫面會停住並建議 start.bat；背景執行時不嚇人', () => {
  const foreground = catalog.cpuWarningText({ background: false, fromFile: true });
  assert.match(foreground, /直接開啟 index\.html/);
  assert.match(foreground, /頁面會停住/);
  assert.match(foreground, /start\.bat/);
  const background = catalog.cpuWarningText({ background: true, fromFile: false });
  assert.match(background, /背景執行/);
  assert.doesNotMatch(background, /停住/);
});

test('isConstrainedDevice：手機、平板與記憶體 4 GB 以下的裝置算「資源有限」，一般電腦不算', () => {
  const ua = {
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    ipadOs: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
  };
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.android, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.iphone, maxTouchPoints: 5 }), true);
  // iPadOS 的 Safari 預設偽裝成 Mac，只能靠觸控點數分辨
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.ipadOs, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.ipadOs, maxTouchPoints: 0 }), false);
  assert.equal(catalog.isConstrainedDevice({ uaMobile: true, userAgent: ua.windows }), true);
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.windows, deviceMemory: 8 }), false);
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.windows, deviceMemory: 4 }), true);
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.windows }), false);
  assert.equal(catalog.isConstrainedDevice(), false);
  // 觸控筆電不是手機：有觸控、但不是行動版瀏覽器、記憶體也夠
  assert.equal(catalog.isConstrainedDevice({ userAgent: ua.windows, maxTouchPoints: 10, deviceMemory: 8 }), false);
});

test('isConstrainedDevice：Firefox Android、Android「電腦版網站」模式與邊界值', () => {
  const firefoxAndroid = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0';
  // Android Chrome 的「電腦版網站」：User-Agent 偽裝成 Linux 桌機、userAgentData.mobile 也是 false，只剩觸控點數可分辨
  const androidDesktopSite = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  const chromebook = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  assert.equal(catalog.isConstrainedDevice({ userAgent: firefoxAndroid, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isConstrainedDevice({ uaMobile: false, userAgent: androidDesktopSite, maxTouchPoints: 5, deviceMemory: 8 }), true);
  assert.equal(catalog.isConstrainedDevice({ uaMobile: false, userAgent: androidDesktopSite, maxTouchPoints: 0, deviceMemory: 8 }), false);
  // 觸控 Chromebook 是電腦，不算
  assert.equal(catalog.isConstrainedDevice({ uaMobile: false, userAgent: chromebook, maxTouchPoints: 10, deviceMemory: 8 }), false);
  // userAgentData 說不是行動版，但 User-Agent 是 Android，仍算
  assert.equal(catalog.isConstrainedDevice({ uaMobile: false, userAgent: firefoxAndroid }), true);
  // 記憶體：4 GB（含）以下算；不是數字時忽略
  assert.equal(catalog.isConstrainedDevice({ userAgent: windows, deviceMemory: 0.5 }), true);
  assert.equal(catalog.isConstrainedDevice({ userAgent: windows, deviceMemory: 4.01 }), false);
  assert.equal(catalog.isConstrainedDevice({ userAgent: windows, deviceMemory: Number.NaN }), false);
  assert.equal(catalog.isConstrainedDevice({ userAgent: windows, deviceMemory: '2' }), false);
});

test('gateTone：CPU 提醒、或資源有限的裝置選了最強版時用警示色，其他情況不用', () => {
  const best = catalog.findModel('siglip2-g16-384');
  const light = catalog.findModel('siglip2-b16-224');
  assert.equal(catalog.gateTone({ cpuWarning: '很慢', model: light, constrained: false }), 'warn');
  assert.equal(catalog.gateTone({ cpuWarning: '', model: best, constrained: true }), 'warn');
  assert.equal(catalog.gateTone({ cpuWarning: '', model: light, constrained: true }), '');
  assert.equal(catalog.gateTone({ cpuWarning: '', model: best, constrained: false }), '');
});

test('defaultModel：資源有限的裝置預設手機版（有的話）或輕量版，其他裝置仍預設最強版', () => {
  catalog.CAPABILITIES.forEach((cap) => {
    const hasMobile = catalog.modelsFor(cap.id).some((m) => m.tier === 'mobile');
    assert.equal(catalog.defaultModel(cap.id).tier, 'best', cap.id);
    assert.equal(catalog.defaultModel(cap.id, { constrained: false }).tier, 'best', cap.id);
    assert.equal(catalog.defaultModel(cap.id, { constrained: true }).tier, hasMobile ? 'mobile' : 'light', cap.id);
  });
});

test('deviceNoteText：只在資源有限的裝置上說明為什麼用輕量版，或提醒最強版可能載不動', () => {
  const light = catalog.findModel('siglip2-b16-224');
  const best = catalog.findModel('siglip2-g16-384');
  assert.match(catalog.deviceNoteText(light, true), /輕量版/);
  assert.match(catalog.deviceNoteText(light, true), /模型/);
  assert.match(catalog.deviceNoteText(best, true), /記憶體/);
  assert.equal(catalog.deviceNoteText(light, false), '');
  assert.equal(catalog.deviceNoteText(best, false), '');
});

test('cpuWarningText：顯示卡可用、只是不支援 shader-f16 時照實說明，不叫使用者改用 start.bat', () => {
  const text = catalog.cpuWarningText({ background: false, fromFile: false, gpu: 'webgpu' });
  assert.match(text, /shader-f16/);
  assert.match(text, /輕量版/);
  assert.doesNotMatch(text, /start\.bat/);
  assert.doesNotMatch(text, /沒有可用的顯示卡/);
});

test('isAppleMobile：iPhone、iPad（含偽裝成 Mac 的 iPadOS）與 iPhone 上的 Chrome 都算，Android 與電腦不算', () => {
  const ua = {
    iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1',
    ipadOld: 'Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
    ipadOs: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  };
  assert.equal(catalog.isAppleMobile({ userAgent: ua.iphoneSafari, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isAppleMobile({ userAgent: ua.iphoneChrome, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isAppleMobile({ userAgent: ua.ipadOld, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isAppleMobile({ userAgent: ua.ipadOs, maxTouchPoints: 5 }), true);
  assert.equal(catalog.isAppleMobile({ userAgent: ua.ipadOs, maxTouchPoints: 0 }), false, 'Mac 電腦沒有觸控點');
  assert.equal(catalog.isAppleMobile({ userAgent: ua.android, maxTouchPoints: 5 }), false);
  assert.equal(catalog.isAppleMobile({ userAgent: ua.windows, maxTouchPoints: 0 }), false);
  assert.equal(catalog.isAppleMobile(), false);
});

test('evictionPlan：可以指定最多留幾個模型，手機上只留接下來要用的那一個', () => {
  const plan = catalog.evictionPlan(['dfine-m-obj2coco', 'owlv2-b16-ensemble'], 'dinov3-vitb16', 'wasm', catalog.CONSTRAINED_MAX_RESIDENT);
  assert.equal(catalog.CONSTRAINED_MAX_RESIDENT, 1);
  assert.deepEqual(plan.keep, ['dinov3-vitb16']);
  assert.deepEqual(plan.evict, ['dfine-m-obj2coco', 'owlv2-b16-ensemble']);
  // 沒有指定時維持原本的上限
  assert.equal(catalog.evictionPlan(['dfine-m-obj2coco'], 'dinov3-vitb16', 'wasm').keep.length, catalog.MAX_RESIDENT);
});

test('evictionPlan：上限必須是正整數', () => {
  assert.throws(() => catalog.evictionPlan([], 'dinov3-vitb16', 'wasm', 0), RangeError);
  assert.throws(() => catalog.evictionPlan([], 'dinov3-vitb16', 'wasm', 1.5), RangeError);
});

test('isBlockedOnAppleMobile：iPhone／iPad 上，CPU 版 400 MB 以上的最強版不能選；輕量版是唯一的選擇，一律保留', () => {
  assert.equal(catalog.isBlockedOnAppleMobile(catalog.findModel('eva02-l14-448')), true);
  assert.equal(catalog.isBlockedOnAppleMobile(catalog.findModel('siglip2-g16-384')), true);
  assert.equal(catalog.isBlockedOnAppleMobile(catalog.findModel('owlv2-l14-stft')), true);
  assert.equal(catalog.isBlockedOnAppleMobile(catalog.findModel('dfine-x-obj2coco')), false, '65 MB 的最強版照樣能選');
  for (const capability of ['detect', 'find', 'classify', 'describe', 'custom']) {
    const light = catalog.defaultModel(capability, { constrained: true });
    assert.equal(catalog.isBlockedOnAppleMobile(light), false, `${capability} 的輕量版 ${light.name} 在 iPhone 上必須能選`);
  }
});

test('appleMobileWarningText：說明 iPhone 上可能因記憶體不足重新整理，不提電腦才有的 start.bat', () => {
  const text = catalog.appleMobileWarningText();
  assert.match(text, /iPhone/);
  assert.match(text, /重新整理/);
  assert.doesNotMatch(text, /start\.bat/);
  assert.doesNotMatch(text, /這台電腦/);
});

test('deviceNoteText：最強版在這台裝置上不能選時，不叫使用者改用最強版', () => {
  const light = catalog.defaultModel('describe', { constrained: true });
  const usual = catalog.deviceNoteText(light, true);
  assert.match(usual, /改用最強版/);
  const blocked = catalog.deviceNoteText(light, true, { bestAvailable: false });
  assert.doesNotMatch(blocked, /改用最強版/);
  assert.match(blocked, /輕量版/);
  assert.match(blocked, /記憶體不夠/);
});

test('defaultModel：手機的物件偵測有顯示卡時用 365 類的 D-FINE-S，只用 CPU 時用 D-FINE-N；其他模式仍是輕量版', () => {
  assert.equal(catalog.defaultModel('detect', { constrained: true, appleMobile: true, mobileGpu: true }).key, 'dfine-s-obj365');
  assert.equal(catalog.defaultModel('detect', { constrained: true, appleMobile: true, mobileGpu: false }).key, 'dfine-n-coco');
  ['find', 'classify', 'describe', 'custom'].forEach((cap) => {
    assert.equal(catalog.defaultModel(cap, { constrained: true, appleMobile: true, mobileGpu: true }).tier, 'light', cap);
  });
  // Android 手機、平板與記憶體少的電腦也一樣用手機版
  assert.equal(catalog.defaultModel('detect', { constrained: true, mobileGpu: true }).key, 'dfine-s-obj365');
  assert.equal(catalog.defaultModel('detect', { constrained: true }).key, 'dfine-n-coco');
});

test('deviceFor：iPhone／iPad 上只有標明給顯示卡用的手機版能用顯示卡，其他模型一律用 CPU', () => {
  const small = catalog.findModel('dfine-s-obj365');
  const tiny = catalog.findModel('dfine-n-coco');
  const light = catalog.findModel('dfine-m-obj2coco');
  assert.equal(catalog.deviceFor(small, 'webgpu-f16', { appleMobile: true }), 'webgpu');
  assert.equal(catalog.deviceFor(small, 'none', { appleMobile: true }), 'wasm');
  assert.equal(catalog.deviceFor(tiny, 'webgpu-f16', { appleMobile: true }), 'wasm');
  assert.equal(catalog.deviceFor(light, 'webgpu-f16', { appleMobile: true }), 'wasm');
  // 電腦不受影響
  assert.equal(catalog.deviceFor(light, 'webgpu-f16'), 'webgpu');
  assert.equal(catalog.deviceFor(tiny, 'webgpu-f16'), 'webgpu');
});

test('手機版：iPhone 上不會被擋，確認框說明這是手機版', () => {
  const small = catalog.findModel('dfine-s-obj365');
  assert.equal(catalog.isBlockedOnAppleMobile(small), false);
  assert.match(catalog.deviceNoteText(small, true), /手機版/);
  assert.equal(catalog.gateTone({ cpuWarning: '', model: small, constrained: true }), '');
});

test('每個偵測模型都有畫面上預設的信心門檻；給分偏低的 D-FINE-N 門檻比較低', () => {
  catalog.modelsFor('detect').forEach((m) => {
    assert.ok(m.threshold >= 0.1 && m.threshold <= 0.95, m.key);
    // 介面上的滑桿每格 5%
    assert.equal(Math.round(m.threshold * 100) % 5, 0, m.key);
  });
  assert.ok(catalog.findModel('dfine-n-coco').threshold < catalog.findModel('dfine-s-obj365').threshold);
});
