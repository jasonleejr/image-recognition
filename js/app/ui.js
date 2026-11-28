/**
 * 介面工具：安全地建立 DOM（一律使用 textContent，避免 XSS）、狀態列、提示訊息、檔案下載與讀取。
 */
(function (root) {
  'use strict';

  const { detection, media } = root.VisionCore;

  const TOAST_DURATION_MS = 4000;
  const REVOKE_DELAY_MS = 1000;

  /**
   * @param {string} selector
   * @param {ParentNode} [scope]
   * @returns {HTMLElement}
   */
  function $(selector, scope = document) {
    const found = scope.querySelector(selector);
    if (!found) {
      throw new Error(`找不到介面元素：${selector}`);
    }
    return found;
  }

  /**
   * @param {string} tag
   * @param {{ className?: string, text?: unknown, attrs?: Object<string, unknown>,
   *           style?: Object<string, string>, on?: Object<string, EventListener> }} [options]
   * @param {(Node|string)[]} [children]
   * @returns {HTMLElement}
   */
  function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) {
      node.className = options.className;
    }
    if (options.text !== undefined) {
      node.textContent = String(options.text);
    }
    Object.entries(options.attrs || {}).forEach(([key, value]) => node.setAttribute(key, String(value)));
    Object.entries(options.style || {}).forEach(([key, value]) => node.style.setProperty(key, value));
    Object.entries(options.on || {}).forEach(([event, handler]) => node.addEventListener(event, handler));
    children.forEach((child) => node.append(child));
    return node;
  }

  /**
   * @param {string} text
   * @param {'info'|'busy'|'ready'|'error'} [tone]
   */
  function setStatus(text, tone = 'info') {
    const node = $('#status');
    node.textContent = text;
    node.dataset.tone = tone;
  }

  /**
   * @param {string} message
   * @param {'info'|'success'|'warn'|'error'} [tone]
   * @param {number} [durationMs] 顯示多久；長的說明（例如「上次跳掉」）要給比較久
   */
  function toast(message, tone = 'info', durationMs = TOAST_DURATION_MS) {
    const item = el('div', {
      className: `toast toast-${tone}`,
      text: message,
      attrs: { role: tone === 'error' ? 'alert' : 'status' },
    });
    $('#toasts').append(item);
    setTimeout(() => item.remove(), durationMs);
  }

  /** @param {unknown} error */
  function errorMessage(error) {
    if (error instanceof Error && error.message) {
      return error.message;
    }
    return typeof error === 'string' && error ? error : '發生未預期的錯誤';
  }

  /**
   * @param {Blob} blob
   * @param {string} filename
   */
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = el('a', { attrs: { href: url, download: filename } });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }

  /**
   * @param {File} file
   * @returns {Promise<HTMLImageElement>}
   */
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        const check = media.validateImageDimensions(image.naturalWidth, image.naturalHeight);
        if (check.ok) {
          resolve(image);
        } else {
          reject(new Error(check.message));
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`無法讀取圖片「${file.name}」，檔案可能已損毀`));
      };
      image.src = url;
    });
  }

  /**
   * @param {HTMLElement} container
   * @param {string} text
   */
  function emptyState(container, text) {
    container.replaceChildren(el('p', { className: 'empty', text }));
  }

  /**
   * 繪製橫條圖（信心度）。
   * @param {HTMLElement} container
   * @param {{ label: string, value: number, color?: string, highlight?: boolean }[]} items
   */
  function renderBars(container, items) {
    const rows = items.map((item) => {
      const percent = detection.formatPercent(item.value);
      const fillStyle = item.color ? { width: percent, '--bar-color': item.color } : { width: percent };
      return el('div', { className: item.highlight ? 'bar-row is-top' : 'bar-row' }, [
        el('span', { className: 'bar-label', text: item.label, attrs: { title: item.label } }),
        el('span', { className: 'bar-track' }, [el('span', { className: 'bar-fill', style: fillStyle })]),
        el('span', { className: 'bar-value', text: percent }),
      ]);
    });
    container.replaceChildren(...rows);
  }

  root.VisionApp = Object.assign({}, root.VisionApp, {
    ui: Object.freeze({ $, el, setStatus, toast, errorMessage, downloadBlob, loadImage, emptyState, renderBars }),
  });
})(self);
