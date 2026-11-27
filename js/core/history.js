/**
 * 辨識紀錄：新增紀錄（不可變）與匯出 CSV。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { history: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_MAX_ENTRIES = 200;
  const CSV_HEADER = ['時間', '模式', '來源', '結果'];
  const FORMULA_PREFIX = /^[=+\-@\t\r]/;

  /**
   * @typedef {{ time: number, mode: string, source: string, result: string }} HistoryEntry
   */

  function assertEntry(entry) {
    const valid =
      entry &&
      Number.isFinite(entry.time) &&
      typeof entry.mode === 'string' &&
      typeof entry.source === 'string' &&
      typeof entry.result === 'string';
    if (!valid) {
      throw new TypeError('紀錄必須包含 time（數字）、mode、source、result（文字）');
    }
  }

  /**
   * @param {HistoryEntry[]} list 目前紀錄（最新在前）
   * @param {HistoryEntry} entry
   * @param {number} [maxEntries]
   * @returns {HistoryEntry[]}
   */
  function addEntry(list, entry, maxEntries = DEFAULT_MAX_ENTRIES) {
    assertEntry(entry);
    return [{ ...entry }, ...list].slice(0, maxEntries);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * @param {number} time 毫秒時間戳
   * @returns {string} YYYY-MM-DD HH:mm:ss（本地時間）
   */
  function formatTimestamp(time) {
    const d = new Date(time);
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return `${date} ${clock}`;
  }

  /**
   * @param {number} time 毫秒時間戳
   * @returns {string} YYYYMMDD-HHmmss，用於下載檔名
   */
  function fileStamp(time) {
    const d = new Date(time);
    const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
    return `${date}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  /**
   * 以單引號開頭的方式阻擋 Excel 公式注入，並處理需要引號的欄位。
   * @param {string} value
   * @returns {string}
   */
  function csvCell(value) {
    const text = FORMULA_PREFIX.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  /**
   * @param {HistoryEntry[]} list
   * @returns {string}
   */
  function toCsv(list) {
    const rows = list.map((e) => [formatTimestamp(e.time), e.mode, e.source, e.result].map(csvCell).join(','));
    return [CSV_HEADER.join(','), ...rows].join('\r\n');
  }

  /**
   * 重新整理或關閉頁面會清空的資料（系統不把它們存在瀏覽器裡）。
   * 回傳空字串表示沒有東西會遺失；否則回傳給使用者看的說明，例如「自訂辨識 12 張樣本、辨識紀錄 3 筆」。
   * @param {{ samples: number, records: number }} counts
   * @returns {string}
   */
  function unsavedSummary({ samples, records }) {
    const parts = [];
    if (Number.isInteger(samples) && samples > 0) {
      parts.push(`自訂辨識 ${samples} 張樣本`);
    }
    if (Number.isInteger(records) && records > 0) {
      parts.push(`辨識紀錄 ${records} 筆`);
    }
    return parts.join('、');
  }

  return Object.freeze({ DEFAULT_MAX_ENTRIES, addEntry, formatTimestamp, fileStamp, toCsv, unsavedSummary });
});
