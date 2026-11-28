/**
 * 全螢幕掃描畫面：攝影機畫面鋪滿整個螢幕，上方是即時讀數，下方是辨識到的東西與三個按鈕。
 *
 * 手機上開攝影機就自動進入（原本的版面要一直上下捲才看得到畫面和結果）；電腦上按工具列的「全螢幕」進入。
 * 這裡只管畫面：切換樣式、把文字填進去、把按鈕的點擊交給 main.js。攝影機、暫停、記錄等邏輯都還在 main.js。
 * 用固定定位鋪滿視窗，而不是瀏覽器的全螢幕 API——iPhone 的瀏覽器不支援讓任意元素全螢幕。
 */
(function (root) {
  'use strict';

  const { ui } = root.VisionApp;

  /** 下方最多列出幾種東西；再多在手機上也看不完。 */
  const MAX_CHIPS = 12;
  /**
   * 影像與螢幕的長寬比相差不到這個倍數時，把影像放大到填滿螢幕（裁掉一點邊）；
   * 差更多（例如直的手機拿到橫的畫面）就完整顯示、上下留黑邊，不然會裁掉大半張。
   */
  const COVER_LIMIT = 1.45;
  const IDLE_SUMMARY = '對準想辨識的東西';
  /** 沒有開掃描畫面時：影像完整顯示，分類結果的大字橫幅照常畫在影像上。 */
  const PLAIN_FRAME = Object.freeze({ cropX: 0, cropY: 0, padTop: 0, banner: true });

  /**
   * @param {{ onClose: () => void, onFlip: () => void, onPause: () => void, onRecord: () => void, onSave: () => void }} handlers
   */
  function createLiveView(handlers) {
    const viewer = ui.$('#viewer');
    const panel = ui.$('#live');
    const status = ui.$('#status');
    const hudNode = ui.$('#live-hud');
    const dotNode = ui.$('#live-dot');
    const modeNode = ui.$('#live-mode');
    const summaryNode = ui.$('#live-summary');
    const chipsNode = ui.$('#live-chips');
    const pauseButton = ui.$('#live-pause');
    const flipButton = ui.$('#live-flip');
    const closeButton = ui.$('#live-close');
    let open = false;
    let hud = '';
    let paused = false;
    /** 影像在螢幕上的樣子，給畫框的程式用（見 frame()）。 */
    let frame = PLAIN_FRAME;
    /** 目前畫面上的摘要，內容沒變就不重畫（攝影機每秒會回報好幾次）。 */
    let shownSummary = '';

    /** 上方膠囊：有即時讀數就顯示讀數，還沒有（模型下載、載入中）就顯示狀態列的文字。 */
    function syncHud() {
      hudNode.textContent = hud || status.textContent;
      dotNode.dataset.tone = paused ? 'paused' : hud ? 'live' : status.dataset.tone || 'busy';
    }

    function setSummary({ text, chips }) {
      const listed = chips.slice(0, MAX_CHIPS);
      const signature = `${text}|${listed.map((chip) => chip.text).join('|')}`;
      if (signature === shownSummary) {
        return;
      }
      shownSummary = signature;
      summaryNode.textContent = text;
      chipsNode.replaceChildren(...listed.map((chip) => ui.el('li', { className: 'live-chip', text: chip.text, style: { '--chip': chip.color } })));
    }

    /** 依影像的長寬比決定要填滿螢幕還是完整顯示。 */
    function fit(size) {
      if (!open || !size || !(size.width > 0) || !(size.height > 0) || !(viewer.clientHeight > 0)) {
        return;
      }
      const screen = viewer.clientWidth / viewer.clientHeight;
      const image = size.width / size.height;
      const cover = Math.max(screen / image, image / screen) <= COVER_LIMIT;
      viewer.classList.toggle('is-cover', cover);
      // 填滿螢幕時影像有一部分在螢幕外：左右、上下各裁掉影像的多少比例
      const cropX = cover ? Math.max(0, (1 - screen / image) / 2) : 0;
      const cropY = cover ? Math.max(0, (1 - image / screen) / 2) : 0;
      // 上方的讀數列蓋住影像最上面的一段：佔看得到的影像高度的多少（影像沒有填滿螢幕時上方是黑邊，不必讓）
      const barBottom = hudNode.parentElement.getBoundingClientRect().bottom - viewer.getBoundingClientRect().top;
      const padTop = cover ? (Math.max(0, barBottom) / viewer.clientHeight) * (1 - 2 * cropY) : 0;
      frame = Object.freeze({ cropX, cropY, padTop, banner: false });
    }

    function enter() {
      if (open) {
        return;
      }
      open = true;
      frame = Object.freeze({ ...PLAIN_FRAME, banner: false });
      panel.hidden = false;
      viewer.classList.add('is-live');
      document.documentElement.classList.add('is-live-open');
      syncHud();
      pauseButton.focus({ preventScroll: true });
    }

    function exit() {
      if (!open) {
        return;
      }
      open = false;
      frame = PLAIN_FRAME;
      panel.hidden = true;
      viewer.classList.remove('is-live', 'is-cover');
      document.documentElement.classList.remove('is-live-open');
    }

    closeButton.addEventListener('click', () => handlers.onClose());
    flipButton.addEventListener('click', () => handlers.onFlip());
    pauseButton.addEventListener('click', () => handlers.onPause());
    ui.$('#live-record').addEventListener('click', () => handlers.onRecord());
    ui.$('#live-save').addEventListener('click', () => handlers.onSave());
    document.addEventListener('keydown', (event) => {
      if (open && event.key === 'Escape') {
        handlers.onClose();
      }
    });
    // 狀態列（模型下載進度、就緒、錯誤）變了就同步到上方膠囊
    new MutationObserver(syncHud).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['data-tone'] });

    return Object.freeze({
      enter,
      exit,
      isOpen: () => open,
      fit,
      /**
       * @returns {{ cropX: number, cropY: number, padTop: number, banner: boolean }} 影像左右、上下各有多少比例在螢幕外，
       *   以及最上面有多少比例被讀數列蓋住（標籤要畫在看得到的範圍裡）；banner：要不要在影像上畫大字橫幅（掃描畫面的結果顯示在下方卡片，不畫）
       */
      frame: () => frame,
      setSummary,
      /** 還沒有辨識結果時顯示的提示。 */
      clearSummary: () => setSummary({ text: IDLE_SUMMARY, chips: [] }),
      /** @param {string} text 即時讀數；空字串代表還沒有，改顯示狀態列的文字 */
      setHud(text) {
        hud = text;
        syncHud();
      },
      /** @param {boolean} isPaused */
      setPaused(isPaused) {
        paused = isPaused;
        pauseButton.setAttribute('aria-pressed', String(isPaused));
        pauseButton.setAttribute('aria-label', isPaused ? '繼續辨識' : '暫停，看清楚這一格');
        syncHud();
      },
      /** @param {string} title 目前的辨識模式 */
      setMode(title) {
        modeNode.textContent = title;
      },
      /** @param {boolean} visible 這台裝置有前後鏡頭可以切換 */
      setFlipVisible(visible) {
        flipButton.hidden = !visible;
      },
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createLiveView });
})(self);
