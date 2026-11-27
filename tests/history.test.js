'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const history = require('../js/core/history');

const TIME = new Date(2026, 10, 15, 9, 5, 3).getTime();

function entry(result, overrides = {}) {
  return { time: TIME, mode: '物件偵測', source: '攝影機', result, ...overrides };
}

test('addEntry 把新紀錄放在最前面，且不修改原陣列', () => {
  const first = history.addEntry([], entry('A'));
  const second = history.addEntry(first, entry('B'));
  assert.deepEqual(second.map((e) => e.result), ['B', 'A']);
  assert.equal(first.length, 1);
});

test('addEntry 超過上限時刪除最舊的紀錄', () => {
  let list = [];
  for (let i = 0; i < 5; i += 1) {
    list = history.addEntry(list, entry(String(i)), 3);
  }
  assert.deepEqual(list.map((e) => e.result), ['4', '3', '2']);
});

test('addEntry 拒絕缺少必要欄位的紀錄', () => {
  assert.throws(() => history.addEntry([], { time: TIME, mode: 'x' }), TypeError);
  assert.throws(() => history.addEntry([], { ...entry('A'), time: 'yesterday' }), TypeError);
});

test('formatTimestamp 輸出 YYYY-MM-DD HH:mm:ss', () => {
  assert.equal(history.formatTimestamp(TIME), '2026-11-15 09:05:03');
});

test('fileStamp 產生適合檔名的時間字串', () => {
  assert.equal(history.fileStamp(TIME), '20261115-090503');
});

test('toCsv 產生含標題列的 CSV', () => {
  const csv = history.toCsv([entry('人×1')]);
  assert.equal(csv, '時間,模式,來源,結果\r\n2026-11-15 09:05:03,物件偵測,攝影機,人×1');
});

test('toCsv 會處理逗號、引號與換行', () => {
  const csv = history.toCsv([entry('a,"b"\nc')]);
  assert.ok(csv.endsWith('"a,""b""\nc"'));
});

test('toCsv 會阻擋試算表公式注入', () => {
  const csv = history.toCsv([entry('=HYPERLINK("x")')]);
  assert.ok(csv.endsWith(`"'=HYPERLINK(""x"")"`));
  const csv2 = history.toCsv([entry('+1', { mode: '@cmd', source: '-2' })]);
  assert.ok(csv2.endsWith(",'@cmd,'-2,'+1"));
});

test('toCsv 沒有紀錄時只有標題列', () => {
  assert.equal(history.toCsv([]), '時間,模式,來源,結果');
});

test('unsavedSummary：說明重新整理會清空哪些資料；沒有資料時回傳空字串', () => {
  assert.equal(history.unsavedSummary({ samples: 12, records: 3 }), '自訂辨識 12 張樣本、辨識紀錄 3 筆');
  assert.equal(history.unsavedSummary({ samples: 0, records: 2 }), '辨識紀錄 2 筆');
  assert.equal(history.unsavedSummary({ samples: 0, records: 0 }), '');
  assert.equal(history.unsavedSummary({ samples: Number.NaN, records: -1 }), '');
});
