/**
 * 自訂辨識用的 K 最近鄰（KNN）分類器。
 *
 * 原理：先用 DINOv3 把影像轉成特徵向量，再找出與它最相似（餘弦相似度）的 k 個訓練樣本，
 * 由這 k 個樣本「投票」決定類別。這種作法不需要重新訓練神經網路，收集幾十張樣本就能用。
 *
 * 模型是不可變的資料結構：每個操作都回傳新模型，不會修改舊模型。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { knn: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_CLASSES = 10;
  const MAX_SAMPLES_PER_CLASS = 300;
  const MAX_NAME_LENGTH = 20;
  const FORMAT_NAME = 'vision-knn';
  /** 第 2 版起記錄「用哪個特徵模型擷取的」；不同模型的向量不能混用。 */
  const FORMAT_VERSION = 2;
  const MAX_EXTRACTOR_LENGTH = 100;
  const SAVE_PRECISION = 1e5;

  /**
   * @typedef {{ id: number, name: string, samples: number[][] }} KnnClass
   * @typedef {{ extractor: string | null, dim: number | null, nextId: number, classes: KnnClass[] }} KnnModel
   * @typedef {{ classId: number, name: string, confidence: number }} Confidence
   * @typedef {{ classId: number, name: string, confidences: Confidence[] }} Prediction
   */

  /**
   * @param {string | null} [extractor] 特徵模型代號，例如 'dinov3-vitb16'
   * @returns {KnnModel}
   */
  function createModel(extractor = null) {
    return { extractor: validateExtractor(extractor), dim: null, nextId: 1, classes: [] };
  }

  function validateExtractor(extractor) {
    if (extractor === null || extractor === undefined) {
      return null;
    }
    if (typeof extractor !== 'string' || !extractor.trim() || extractor.length > MAX_EXTRACTOR_LENGTH) {
      throw new Error('特徵模型代號格式不正確');
    }
    return extractor;
  }

  /**
   * 更換特徵模型。已經有樣本時不允許，因為舊樣本的向量是用舊模型算的。
   * @param {KnnModel} model
   * @param {string} extractor
   * @returns {KnnModel}
   */
  function withExtractor(model, extractor) {
    const next = validateExtractor(extractor);
    if (next === model.extractor) {
      return model;
    }
    if (totalSamples(model) > 0) {
      throw new Error('已經收集了樣本，不能更換特徵模型；請先清空所有樣本');
    }
    return { ...model, extractor: next, dim: null };
  }

  function validateName(name, existingClasses) {
    if (typeof name !== 'string') {
      throw new Error('類別名稱必須是文字');
    }
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('類別名稱不可空白');
    }
    if (trimmed.length > MAX_NAME_LENGTH) {
      throw new Error(`類別名稱最多 ${MAX_NAME_LENGTH} 個字`);
    }
    if (existingClasses.some((c) => c.name === trimmed)) {
      throw new Error(`類別「${trimmed}」已經存在`);
    }
    return trimmed;
  }

  function totalSamples(model) {
    return model.classes.reduce((sum, c) => sum + c.samples.length, 0);
  }

  function withDimReset(model) {
    return totalSamples(model) === 0 ? { ...model, dim: null } : model;
  }

  function findClass(model, classId) {
    const found = model.classes.find((c) => c.id === classId);
    if (!found) {
      throw new Error('找不到指定的類別');
    }
    return found;
  }

  /**
   * @param {KnnModel} model
   * @param {string} name
   * @returns {KnnModel}
   */
  function addClass(model, name) {
    if (model.classes.length >= MAX_CLASSES) {
      throw new Error(`最多只能建立 ${MAX_CLASSES} 個類別（已達上限）`);
    }
    const trimmed = validateName(name, model.classes);
    const newClass = { id: model.nextId, name: trimmed, samples: [] };
    return { ...model, nextId: model.nextId + 1, classes: [...model.classes, newClass] };
  }

  /**
   * @param {KnnModel} model
   * @param {number} classId
   * @returns {KnnModel}
   */
  function removeClass(model, classId) {
    return withDimReset({ ...model, classes: model.classes.filter((c) => c.id !== classId) });
  }

  /**
   * @param {KnnModel} model
   * @param {number} classId
   * @returns {KnnModel}
   */
  function clearSamples(model, classId) {
    findClass(model, classId);
    const classes = model.classes.map((c) => (c.id === classId ? { ...c, samples: [] } : c));
    return withDimReset({ ...model, classes });
  }

  /**
   * 將向量正規化成長度 1，之後兩向量的內積就等於餘弦相似度。
   * @param {ArrayLike<number>} vector
   * @returns {number[]}
   */
  function normalize(vector) {
    const values = Array.from(vector || []);
    if (!values.length || values.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new Error('特徵向量必須是有限數值組成的非空陣列');
    }
    const norm = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0));
    if (norm === 0) {
      throw new Error('無法使用零向量');
    }
    return values.map((v) => v / norm);
  }

  function assertDim(model, length) {
    if (model.dim !== null && model.dim !== length) {
      throw new Error(`特徵向量維度不符（需要 ${model.dim}，收到 ${length}）`);
    }
  }

  /**
   * @param {KnnModel} model
   * @param {number} classId
   * @returns {boolean}
   */
  function isClassFull(model, classId) {
    return findClass(model, classId).samples.length >= MAX_SAMPLES_PER_CLASS;
  }

  /**
   * @param {KnnModel} model
   * @param {number} classId
   * @param {ArrayLike<number>} embedding
   * @returns {KnnModel} 類別已滿時回傳原模型
   */
  function addSample(model, classId, embedding) {
    const target = findClass(model, classId);
    const vector = normalize(embedding);
    assertDim(model, vector.length);
    if (target.samples.length >= MAX_SAMPLES_PER_CLASS) {
      return model;
    }
    const classes = model.classes.map((c) => (c.id === classId ? { ...c, samples: [...c.samples, vector] } : c));
    return { ...model, dim: vector.length, classes };
  }

  /** @param {KnnModel} model */
  function canPredict(model) {
    return totalSamples(model) > 0;
  }

  function dot(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) {
      sum += a[i] * b[i];
    }
    return sum;
  }

  /**
   * 實際使用的 k 不超過「樣本最少的類別」的樣本數。
   * 否則只有 1 張樣本的類別最多只能拿到 1 票，永遠贏不了樣本多的類別。
   * @param {KnnModel} model
   * @param {number} k
   * @returns {number}
   */
  function effectiveK(model, k) {
    const sizes = model.classes.map((c) => c.samples.length).filter((size) => size > 0);
    return Math.min(k, ...sizes);
  }

  /**
   * @param {KnnModel} model
   * @param {ArrayLike<number>} embedding
   * @param {number} k 取最近的幾個樣本投票
   * @returns {Prediction | null}
   */
  function predict(model, embedding, k) {
    if (!Number.isInteger(k) || k < 1) {
      throw new RangeError('k 必須是正整數');
    }
    if (!canPredict(model)) {
      return null;
    }
    const query = normalize(embedding);
    assertDim(model, query.length);

    const neighbors = model.classes
      .flatMap((c) => c.samples.map((s) => ({ classId: c.id, similarity: dot(query, s) })))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, effectiveK(model, k));

    const confidences = model.classes
      .map((c) => {
        const votes = neighbors.filter((n) => n.classId === c.id);
        const best = votes.length ? votes[0].similarity : -Infinity;
        return { classId: c.id, name: c.name, confidence: votes.length / neighbors.length, best };
      })
      .sort((a, b) => b.confidence - a.confidence || b.best - a.best)
      .map(({ classId, name, confidence }) => ({ classId, name, confidence }));

    return { classId: confidences[0].classId, name: confidences[0].name, confidences };
  }

  /**
   * @param {KnnModel} model
   * @returns {string} JSON 字串，可存檔後再匯入
   */
  function serialize(model) {
    const round = (v) => Math.round(v * SAVE_PRECISION) / SAVE_PRECISION;
    return JSON.stringify({
      format: FORMAT_NAME,
      version: FORMAT_VERSION,
      extractor: model.extractor,
      dim: model.dim,
      classes: model.classes.map((c) => ({ name: c.name, samples: c.samples.map((s) => s.map(round)) })),
    });
  }

  function parseJson(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error('檔案不是有效的 JSON 格式');
    }
  }

  function validateHeader(data) {
    if (!data || typeof data !== 'object' || data.format !== FORMAT_NAME) {
      throw new Error('檔案格式不正確，請選擇本系統匯出的模型檔');
    }
    if (data.version === 1) {
      throw new Error('這是舊版（MobileNet 特徵）匯出的模型，與新的特徵模型不相容，請重新收集樣本');
    }
    if (data.version !== FORMAT_VERSION) {
      throw new Error(`不支援的模型版本：${data.version}`);
    }
    if (!Array.isArray(data.classes)) {
      throw new Error('模型檔缺少類別資料');
    }
    if (data.classes.length > MAX_CLASSES) {
      throw new Error(`類別數量超過上限（${MAX_CLASSES}）`);
    }
  }

  function validateSamples(samples, dim, className) {
    if (!Array.isArray(samples)) {
      throw new Error(`類別「${className}」的樣本資料格式錯誤`);
    }
    if (samples.length > MAX_SAMPLES_PER_CLASS) {
      throw new Error(`類別「${className}」的樣本數超過上限（${MAX_SAMPLES_PER_CLASS}）`);
    }
    if (samples.some((s) => !Array.isArray(s) || s.length !== dim)) {
      throw new Error(`類別「${className}」的特徵向量維度不符`);
    }
  }

  /**
   * 從 JSON 字串還原模型；內容來自使用者檔案，因此逐項驗證。
   * @param {string} text
   * @returns {KnnModel}
   */
  function deserialize(text) {
    const data = parseJson(text);
    validateHeader(data);
    return data.classes.reduce((model, raw) => {
      const safe = raw && typeof raw === 'object' ? raw : {};
      const withClass = addClass(model, safe.name);
      const created = withClass.classes[withClass.classes.length - 1];
      validateSamples(safe.samples, data.dim, created.name);
      return safe.samples.reduce((m, s) => addSample(m, created.id, s), withClass);
    }, createModel(validateExtractor(data.extractor)));
  }

  return Object.freeze({
    MAX_CLASSES,
    MAX_SAMPLES_PER_CLASS,
    MAX_NAME_LENGTH,
    createModel,
    withExtractor,
    addClass,
    removeClass,
    clearSamples,
    addSample,
    isClassFull,
    totalSamples,
    canPredict,
    predict,
    serialize,
    deserialize,
  });
});
