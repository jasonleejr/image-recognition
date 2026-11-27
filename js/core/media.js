/**
 * 媒體輸入的驗證與錯誤訊息：圖片檔檢查、攝影機錯誤的中文說明。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { media: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  /** 檔案很小的圖片也可能宣告極大的尺寸，解碼後會吃光記憶體，所以另外限制像素總數。 */
  const MAX_IMAGE_PIXELS = 50 * 1000 * 1000;
  const ALLOWED_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp']);

  const CAMERA_MESSAGES = Object.freeze({
    NotAllowedError: '瀏覽器沒有使用攝影機的權限，請點網址列左側的圖示，選擇「允許」攝影機後再試一次。',
    NotFoundError: '找不到攝影機，請確認攝影機已連接。',
    NotReadableError: '攝影機可能正被其他程式（例如視訊會議軟體）使用，請先關閉後再試一次。',
    OverconstrainedError: '攝影機不支援要求的解析度，請改選其他攝影機。',
    SecurityError: '因瀏覽器安全限制無法開啟攝影機，請改用 start.bat 啟動本機伺服器後再開啟網頁。',
  });

  /**
   * @param {{ type?: string, size?: number, name?: string } | null} file
   * @returns {{ ok: true } | { ok: false, message: string }}
   */
  function validateImageFile(file) {
    if (!file) {
      return { ok: false, message: '沒有選擇檔案' };
    }
    const label = file.name ? `「${file.name}」` : '檔案';
    if (!ALLOWED_TYPES.includes(file.type)) {
      return { ok: false, message: `${label}的格式不支援，請使用 JPG、PNG、WebP、GIF 或 BMP 圖片` };
    }
    if (!(file.size > 0)) {
      return { ok: false, message: `${label}是空檔案` };
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return { ok: false, message: `${label}太大了，請使用 20 MB 以下的圖片` };
    }
    return { ok: true };
  }

  /**
   * @param {number} width
   * @param {number} height
   * @returns {{ ok: true } | { ok: false, message: string }}
   */
  function validateImageDimensions(width, height) {
    if (!(width > 0) || !(height > 0)) {
      return { ok: false, message: '無法讀取圖片內容，檔案可能已損毀' };
    }
    if (width * height > MAX_IMAGE_PIXELS) {
      return { ok: false, message: `圖片尺寸太大（${width}×${height}），請先縮小後再使用` };
    }
    return { ok: true };
  }

  /**
   * @param {unknown} error getUserMedia 拋出的錯誤
   * @returns {string}
   */
  function cameraErrorMessage(error) {
    const name = error && typeof error === 'object' ? error.name : undefined;
    if (name && Object.prototype.hasOwnProperty.call(CAMERA_MESSAGES, name)) {
      return CAMERA_MESSAGES[name];
    }
    const detail = error && typeof error === 'object' && error.message ? `（${error.message}）` : '';
    return `無法開啟攝影機${detail}`;
  }

  return Object.freeze({
    MAX_IMAGE_BYTES,
    MAX_IMAGE_PIXELS,
    ALLOWED_TYPES,
    validateImageFile,
    validateImageDimensions,
    cameraErrorMessage,
  });
});
