/**
 * 「自訂文字分類」與「用文字找物件」的候選類別解析。
 *
 * 每行一個類別，格式：「中文名稱=英文描述」，英文可省略。
 *   貓=cat            → 畫面顯示「貓」，模型看到 "cat"
 *   珍珠奶茶          → 畫面與模型都用「珍珠奶茶」
 * 為什麼建議附英文：SigLIP 2 的訓練資料約 90% 是英文，論文公布的分數也是用英文類別量的；
 * 中文可以用，但沒有官方分數可以參考。OWLv2 只看得懂英文，所以「用文字找物件」一定要附英文。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { prompts: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LABELS = 20;
  const MAX_LABEL_LENGTH = 60;
  const SEPARATOR = /[=＝]/;
  const LATIN = /[A-Za-z]/;
  const ENGLISH_TEMPLATE = 'This is a photo of {}.';
  const CHINESE_TEMPLATE = '這是一張{}的照片。';

  /**
   * @typedef {{ display: string, query: string, hasEnglish: boolean }} LabelPrompt
   */

  /**
   * @param {unknown} text 使用者輸入的多行文字
   * @returns {{ labels: LabelPrompt[], errors: string[] }}
   */
  function parseLabels(text) {
    if (typeof text !== 'string') {
      return { labels: [], errors: ['請輸入候選類別'] };
    }
    const errors = [];
    const seen = new Set();
    const labels = [];
    text.split(/\r?\n/).forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }
      const [rawDisplay, ...rest] = trimmed.split(SEPARATOR);
      const display = rawDisplay.trim();
      const english = rest.join('=').trim();
      const query = english || display;
      if (!display) {
        errors.push(`第 ${index + 1} 行缺少名稱`);
        return;
      }
      if (display.length > MAX_LABEL_LENGTH || query.length > MAX_LABEL_LENGTH) {
        errors.push(`第 ${index + 1} 行太長（最多 ${MAX_LABEL_LENGTH} 字）`);
        return;
      }
      if (seen.has(display)) {
        errors.push(`「${display}」重複了`);
        return;
      }
      seen.add(display);
      labels.push(Object.freeze({ display, query, hasEnglish: LATIN.test(query) }));
    });
    if (labels.length > MAX_LABELS) {
      errors.push(`最多 ${MAX_LABELS} 個類別，只使用前 ${MAX_LABELS} 個`);
    }
    return { labels: labels.slice(0, MAX_LABELS), errors };
  }

  /**
   * 依語言套用描述句型。SigLIP 系列用完整句子比單一名詞準。
   * 類別名稱轉成小寫：SigLIP 2 官方說明指出模型是用小寫文字訓練的（中文不受影響）。
   * @param {LabelPrompt} label
   * @returns {string}
   */
  function hypothesis(label) {
    const template = label.hasEnglish ? ENGLISH_TEMPLATE : CHINESE_TEMPLATE;
    return template.replace('{}', label.query.toLowerCase());
  }

  /** @param {LabelPrompt[]} labels */
  function missingEnglish(labels) {
    return labels.filter((l) => !l.hasEnglish).map((l) => l.display);
  }

  return Object.freeze({ MAX_LABELS, MAX_LABEL_LENGTH, parseLabels, hypothesis, missingEnglish });
});
