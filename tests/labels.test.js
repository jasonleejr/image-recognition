'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const labels = require('../js/core/labels');

test('COCO 標籤表包含全部 80 個類別', () => {
  assert.equal(Object.keys(labels.COCO_LABELS_ZH).length, 80);
});

test('COCO 標籤表不可被修改', () => {
  assert.ok(Object.isFrozen(labels.COCO_LABELS_ZH));
});

test('toChinese 將已知的英文類別翻成中文', () => {
  assert.equal(labels.toChinese('person'), '人');
  assert.equal(labels.toChinese('cell phone'), '手機');
  assert.equal(labels.toChinese('teddy bear'), '泰迪熊');
});

test('自己訓練的模型（Open Images 類別名稱）30 類都有中文名稱', () => {
  const { id2label } = require('../models/own-detector-v2/config.json');
  const names = Object.values(id2label);
  assert.equal(names.length, 30);
  names.forEach((name) => assert.match(labels.toChinese(name), /^[一-鿿]+$/, name));
  assert.equal(labels.toChinese('Mobile phone'), '手機');
  assert.equal(labels.toChinese('Computer mouse'), '滑鼠');
});

test('toChinese 遇到未知類別時回傳原字串', () => {
  assert.equal(labels.toChinese('spaceship'), 'spaceship');
});

test('toChinese 遇到非字串輸入時回傳空字串', () => {
  assert.equal(labels.toChinese(undefined), '');
  assert.equal(labels.toChinese(42), '');
});

test('primaryImageNetName 取逗號前的第一個名稱並去除空白', () => {
  assert.equal(labels.primaryImageNetName('tabby, tabby cat'), 'tabby');
  assert.equal(labels.primaryImageNetName('  golden retriever  '), 'golden retriever');
});

test('primaryImageNetName 遇到非字串輸入時回傳空字串', () => {
  assert.equal(labels.primaryImageNetName(null), '');
});

test('D-FINE 設定檔的 VOC 式名稱也能翻成中文', () => {
  assert.equal(labels.toChinese('sofa'), labels.toChinese('couch'));
  assert.equal(labels.toChinese('tvmonitor'), labels.toChinese('tv'));
  assert.equal(labels.toChinese('diningtable'), '餐桌');
  assert.equal(labels.canonicalLabel('motorbike'), 'motorcycle');
  assert.equal(labels.canonicalLabel('person'), 'person');
  assert.equal(labels.canonicalLabel(3), '');
});

test('每個別名都對應到 COCO 標籤表裡存在的類別', () => {
  Object.values(labels.LABEL_ALIASES).forEach((name) => assert.ok(name in labels.COCO_LABELS_ZH, name));
});

// D-FINE Objects365 版設定檔（onnx-community/dfine_s_obj365-ONNX @ a61e4cd）裡的 365 個類別名稱，照原樣（含原資料集的拼字）
const OBJECTS365_NAMES = require('./fixtures/objects365-names.json');

test('Objects365 的 365 個類別每一個都有中文名稱', () => {
  assert.equal(OBJECTS365_NAMES.length, 365);
  assert.equal(Object.keys(labels.OBJECTS365_LABELS_ZH).length, 365);
  OBJECTS365_NAMES.forEach((name) => {
    const zh = labels.toChinese(name);
    assert.notEqual(zh, name, `「${name}」沒有翻成中文`);
    assert.match(zh, /[一-鿿]/, name);
  });
});

test('toChinese 不分大小寫：Objects365 的名稱是大寫開頭', () => {
  assert.equal(labels.toChinese('Sneakers'), '運動鞋');
  assert.equal(labels.toChinese('Cell Phone'), '手機');
  assert.equal(labels.toChinese('Cabinet/shelf'), '櫃子');
  assert.equal(labels.toChinese('PERSON'), '人');
});

test('COCO 與 Objects365 都有的類別，中文名稱一致', () => {
  Object.keys(labels.COCO_LABELS_ZH)
    .filter((key) => Object.prototype.hasOwnProperty.call(labels.OBJECTS365_LABELS_ZH, key))
    .forEach((key) => assert.equal(labels.OBJECTS365_LABELS_ZH[key], labels.COCO_LABELS_ZH[key], key));
});

test('Objects365 標籤表不可被修改', () => {
  assert.ok(Object.isFrozen(labels.OBJECTS365_LABELS_ZH));
});

test('isPlaceholderLabel：Objects365 設定檔第 0 類是佔位用的「None」，不是物件', () => {
  assert.equal(labels.isPlaceholderLabel('None'), true);
  assert.equal(labels.isPlaceholderLabel('Person'), false);
  assert.equal(labels.isPlaceholderLabel(undefined), true);
});
