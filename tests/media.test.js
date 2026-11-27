'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const media = require('../js/core/media');

test('validateImageFile 接受常見圖片格式', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp']) {
    assert.deepEqual(media.validateImageFile({ type, size: 1024 }), { ok: true });
  }
});

test('validateImageFile 拒絕非圖片檔', () => {
  const result = media.validateImageFile({ type: 'application/pdf', size: 1024, name: 'a.pdf' });
  assert.equal(result.ok, false);
  assert.match(result.message, /a\.pdf/);
  assert.match(result.message, /格式/);
});

test('validateImageFile 拒絕過大的檔案', () => {
  const result = media.validateImageFile({ type: 'image/png', size: media.MAX_IMAGE_BYTES + 1, name: 'big.png' });
  assert.equal(result.ok, false);
  assert.match(result.message, /太大/);
});

test('validateImageFile 拒絕空檔案與空值', () => {
  assert.equal(media.validateImageFile({ type: 'image/png', size: 0 }).ok, false);
  assert.equal(media.validateImageFile(null).ok, false);
});

test('validateImageDimensions 接受一般尺寸的圖片', () => {
  assert.deepEqual(media.validateImageDimensions(4000, 3000), { ok: true });
});

test('validateImageDimensions 拒絕像素總數過大的圖片（避免瀏覽器記憶體不足）', () => {
  const result = media.validateImageDimensions(30000, 30000);
  assert.equal(result.ok, false);
  assert.match(result.message, /尺寸太大/);
});

test('validateImageDimensions 剛好在上限時仍可接受', () => {
  assert.equal(media.validateImageDimensions(media.MAX_IMAGE_PIXELS, 1).ok, true);
  assert.equal(media.validateImageDimensions(media.MAX_IMAGE_PIXELS + 1, 1).ok, false);
});

test('validateImageDimensions 拒絕無法解碼（寬或高為 0）的圖片', () => {
  assert.equal(media.validateImageDimensions(0, 100).ok, false);
  assert.equal(media.validateImageDimensions(100, Number.NaN).ok, false);
});

test('cameraErrorMessage 依錯誤類型提供中文說明', () => {
  assert.match(media.cameraErrorMessage({ name: 'NotAllowedError' }), /允許/);
  assert.match(media.cameraErrorMessage({ name: 'NotFoundError' }), /找不到/);
  assert.match(media.cameraErrorMessage({ name: 'NotReadableError' }), /其他程式/);
  assert.match(media.cameraErrorMessage({ name: 'OverconstrainedError' }), /解析度/);
  assert.match(media.cameraErrorMessage({ name: 'SecurityError' }), /安全/);
  assert.match(media.cameraErrorMessage({ name: 'Weird', message: 'boom' }), /boom/);
  assert.match(media.cameraErrorMessage(undefined), /攝影機/);
});

test('cameraErrorMessage 沒有錯誤訊息時仍回傳可讀文字', () => {
  assert.match(media.cameraErrorMessage({ name: 'Weird' }), /攝影機/);
});
