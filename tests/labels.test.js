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
