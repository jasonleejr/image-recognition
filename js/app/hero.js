/**
 * 開頭區塊：
 *   1. 「辨識掃描場」畫布：一片點陣、一道往下掃的光帶，每隔幾秒用四角括號鎖定一塊區域並標上名稱與分數。
 *      純裝飾（aria-hidden），不影響辨識功能。畫面捲走、分頁切到背景、或系統要求減少動態時就停下來，
 *      不和模型搶運算；減少動態時只畫一張靜態畫面。
 *   2. 五個模式捷徑：點了就切到對應的分頁並捲到工作台（沒有 JavaScript 時是一般的錨點連結）。
 */
(function (root) {
  'use strict';

  const { scanfield } = root.VisionCore;

  const FRAME_MS = 1000 / 30; // 最多每秒 30 張就夠順，省一半電
  const SCAN_PERIOD_MS = 5200;
  const SCAN_BAND_SHARE = 0.09; // 光帶半寬：畫面高度的 9%
  const LOCK_EVERY_MS = 2600;
  const LOCK_CLOSE_MS = 520;
  const LOCK_HOLD_MS = 1500;
  const LOCK_FADE_MS = 500;
  const LOCK_INFLATE_PX = 26; // 鎖定框收攏前多出來的距離
  const STATIC_TIME_MS = 2400;
  const MAX_DPR = 2;
  const LINK_DISTANCE_SHARE = 0.085; // 兩點距離在短邊的 8.5% 以內才連線
  const MAX_LINKS = 3;
  const LINK_GLOW_MIN = 0.25;
  const SEED = 20261128;
  const LABELS = Object.freeze(['人', '貓', '狗', '杯子', '筆電', '手機', '椅子', '盆栽', '腳踏車', '時鐘', '書', '鍵盤']);
  const TONE_RGB = Object.freeze({ ink: '245, 245, 247', violet: '128, 82, 255', amber: '255, 184, 41', teal: '47, 211, 168' });
  const VIOLET = '128, 82, 255';
  const MONO = 'ui-monospace, "Cascadia Mono", Consolas, Menlo, monospace';
  const SANS = '"Segoe UI", "Microsoft JhengHei UI", "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", system-ui, sans-serif';

  const reducedMotion = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function isConstrained() {
    const profile = root.VisionApp && root.VisionApp.deviceProfile;
    return Boolean(profile && profile.constrained);
  }

  /**
   * 攝影機開著時模型每一幀都在辨識，動畫停下來把運算讓給它。
   * 下載模型時不停：那段時間主要在等網路，第一次開頁的手機可能要等一分鐘，停住看起來像當掉。
   */
  function appIsWorking() {
    const video = document.getElementById('video');
    return Boolean(video) && !video.paused && !video.ended && video.readyState > 0;
  }

  /** @param {() => void} onChange 攝影機開始或停止時呼叫 */
  function watchAppWork(onChange) {
    const video = document.getElementById('video');
    if (video) {
      ['play', 'pause', 'ended', 'emptied'].forEach((type) => video.addEventListener(type, onChange));
    }
  }

  function drawScanBand(ctx, width, scanY, band) {
    const glow = ctx.createLinearGradient(0, scanY - band * 2, 0, scanY);
    glow.addColorStop(0, `rgba(${VIOLET}, 0)`);
    glow.addColorStop(1, `rgba(${VIOLET}, 0.2)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, scanY - band * 2, width, band * 2);
    ctx.fillStyle = `rgba(${VIOLET}, 0.95)`;
    ctx.fillRect(0, scanY - 0.5, width, 1);
  }

  /**
   * 網格線分兩筆畫：全部的線先用很淡的白色畫一次，掃描光帶附近的線再用紫色描亮。
   */
  function drawLinks(ctx, points, links, scanY, band) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(245, 245, 247, 0.075)';
    ctx.beginPath();
    for (const [a, b] of links) {
      ctx.moveTo(points[a].x, points[a].y);
      ctx.lineTo(points[b].x, points[b].y);
    }
    ctx.stroke();
    ctx.strokeStyle = `rgba(${VIOLET}, 0.55)`;
    ctx.beginPath();
    for (const [a, b] of links) {
      if (scanfield.scanGlow((points[a].y + points[b].y) / 2, scanY, band) > LINK_GLOW_MIN) {
        ctx.moveTo(points[a].x, points[a].y);
        ctx.lineTo(points[b].x, points[b].y);
      }
    }
    ctx.stroke();
  }

  function insideBox(point, box) {
    return Boolean(box) && point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
  }

  function drawPoints(ctx, points, now, scanY, band, box) {
    for (const p of points) {
      const glow = scanfield.scanGlow(p.y, scanY, band);
      const twinkle = 0.55 + 0.45 * Math.sin(now / 900 + p.phase);
      const locked = insideBox(p, box);
      const rgb = locked ? TONE_RGB.amber : TONE_RGB[p.tone];
      const base = p.tone === 'ink' && !locked ? 0.5 : 0.85;
      const alpha = Math.min(1, base * twinkle + glow * 0.6);
      const size = p.size * 1.15 + glow * 1.8;
      ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      if (p.size > 2.3) {
        // 大一點的點畫成「＋」，像量測標記
        ctx.fillRect(p.x - size, p.y - 0.5, size * 2, 1);
        ctx.fillRect(p.x - 0.5, p.y - size, 1, size * 2);
      } else {
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
      }
    }
  }

  function drawBrackets(ctx, box, inflate, alpha) {
    const x = box.x - inflate;
    const y = box.y - inflate;
    const w = box.w + inflate * 2;
    const h = box.h + inflate * 2;
    const arm = Math.min(w, h) * 0.22;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.92 * alpha).toFixed(3)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y + arm); ctx.lineTo(x, y); ctx.lineTo(x + arm, y);
    ctx.moveTo(x + w - arm, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + arm);
    ctx.moveTo(x + w, y + h - arm); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - arm, y + h);
    ctx.moveTo(x + arm, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - arm);
    // 中心的小十字
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy);
    ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5);
    ctx.stroke();
  }

  function drawTag(ctx, box, progress, alpha) {
    const score = (box.score * progress).toFixed(2);
    ctx.font = `600 12px ${SANS}`;
    const nameWidth = ctx.measureText(box.label).width;
    ctx.font = `500 11px ${MONO}`;
    const scoreWidth = ctx.measureText(score).width;
    const tagWidth = nameWidth + scoreWidth + 22;
    const tagX = box.x;
    const tagY = Math.max(0, box.y - 26);
    ctx.fillStyle = `rgba(${VIOLET}, ${alpha.toFixed(3)})`;
    ctx.fillRect(tagX, tagY, tagWidth, 20);
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
    ctx.textBaseline = 'middle';
    ctx.font = `600 12px ${SANS}`;
    ctx.fillText(box.label, tagX + 7, tagY + 10.5);
    ctx.font = `500 11px ${MONO}`;
    ctx.fillText(score, tagX + nameWidth + 15, tagY + 10.5);
    // 右下角的座標讀數
    ctx.fillStyle = `rgba(154, 154, 154, ${alpha.toFixed(3)})`;
    ctx.font = `400 10px ${MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(`X${Math.round(box.x)} Y${Math.round(box.y)}`, box.x + box.w, box.y + box.h + 14);
    ctx.textAlign = 'left';
  }

  function drawLock(ctx, lock, now) {
    const elapsed = now - lock.start;
    const progress = scanfield.easeOutCubic(elapsed / LOCK_CLOSE_MS);
    const fadeStart = LOCK_CLOSE_MS + LOCK_HOLD_MS;
    const alpha = elapsed <= fadeStart ? 1 : Math.max(0, 1 - (elapsed - fadeStart) / LOCK_FADE_MS);
    if (alpha <= 0) {
      return;
    }
    drawBrackets(ctx, lock.box, (1 - progress) * LOCK_INFLATE_PX, alpha * Math.max(0.25, progress));
    if (progress > 0.6) {
      drawTag(ctx, lock.box, progress, alpha);
    }
  }

  /**
   * @param {HTMLCanvasElement} canvas
   */
  function createField(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    let size = { width: 0, height: 0 };
    let points = Object.freeze([]);
    let links = Object.freeze([]);
    let lockRandom = scanfield.createRandom(SEED + 1);
    let lock = null;
    let rafId = 0;
    let lastFrame = 0;
    let onScreen = true;

    function nextLock(now) {
      const box = scanfield.lockBox({ width: size.width, height: size.height, random: lockRandom, labels: LABELS });
      return Object.freeze({ box, start: now });
    }

    function draw(now) {
      const { width, height } = size;
      if (!width || !height) {
        return;
      }
      if (!lock || now - lock.start >= LOCK_EVERY_MS) {
        lock = nextLock(now);
      }
      const band = height * SCAN_BAND_SHARE;
      const scanY = ((now % SCAN_PERIOD_MS) / SCAN_PERIOD_MS) * (height + band * 2) - band;
      ctx.clearRect(0, 0, width, height);
      drawScanBand(ctx, width, scanY, band);
      drawLinks(ctx, points, links, scanY, band);
      drawPoints(ctx, points, now, scanY, band, lock.box);
      drawLock(ctx, lock, now);
    }

    function drawStill() {
      if (!size.width || !size.height) {
        return; // 還沒量到尺寸（例如畫布暫時不顯示），等 resize 再畫
      }
      lock = Object.freeze({ box: lock ? lock.box : nextLock(0).box, start: STATIC_TIME_MS - LOCK_CLOSE_MS - 200 });
      draw(STATIC_TIME_MS);
    }

    function shouldRun() {
      return onScreen && !document.hidden && !reducedMotion.matches && !appIsWorking() && size.width > 0;
    }

    function tick(now) {
      rafId = 0;
      if (!shouldRun()) {
        return;
      }
      if (now - lastFrame >= FRAME_MS) {
        lastFrame = now;
        draw(now);
      }
      rafId = root.requestAnimationFrame(tick);
    }

    function sync() {
      if (shouldRun()) {
        if (!rafId) {
          rafId = root.requestAnimationFrame(tick);
        }
        return;
      }
      if (rafId) {
        root.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (reducedMotion.matches) {
        drawStill();
      }
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      const dpr = Math.min(root.devicePixelRatio || 1, MAX_DPR);
      // 尺寸和解析度都沒變就不用重算；縮放瀏覽器、換到另一個螢幕時 dpr 會變，要重畫才不會糊
      if (!width || !height || (width === size.width && height === size.height && dpr === size.dpr)) {
        return;
      }
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      size = Object.freeze({ width, height, dpr });
      points = scanfield.buildField({
        width,
        height,
        count: scanfield.pointCountFor(width, height, isConstrained()),
        random: scanfield.createRandom(SEED),
      });
      links = scanfield.linkNeighbors(points, Math.min(width, height) * LINK_DISTANCE_SHARE, MAX_LINKS);
      lockRandom = scanfield.createRandom(SEED + 1);
      lock = null;
      if (reducedMotion.matches) {
        drawStill();
      }
      sync();
    }

    if ('ResizeObserver' in root) {
      new ResizeObserver(resize).observe(canvas);
    }
    root.addEventListener('resize', resize); // 瀏覽器縮放（dpr 改變）不一定會觸發 ResizeObserver
    watchAppWork(sync);
    if ('IntersectionObserver' in root) {
      new IntersectionObserver((entries) => {
        onScreen = entries.some((entry) => entry.isIntersecting);
        sync();
      }).observe(canvas);
    }
    document.addEventListener('visibilitychange', sync);
    if (typeof reducedMotion.addEventListener === 'function') {
      reducedMotion.addEventListener('change', sync);
    }
    resize();
    return Object.freeze({ resize });
  }

  function bindShortcuts() {
    document.querySelectorAll('[data-goto-mode]').forEach((link) => {
      link.addEventListener('click', (event) => {
        // 按住 Ctrl／⌘／Shift 或用中鍵點：照瀏覽器原本的行為（開新分頁、新視窗）
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
          return;
        }
        const tab = document.getElementById(`tab-${link.dataset.gotoMode}`);
        const workbench = document.getElementById('workbench');
        if (!tab || !workbench) {
          return;
        }
        event.preventDefault();
        // 已經在這個模式就只捲過去；再切一次會把畫面上的辨識結果清掉
        if (tab.getAttribute('aria-selected') !== 'true') {
          tab.click();
        }
        workbench.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'start' });
        tab.focus({ preventScroll: true });
      });
    });
  }

  // 手機等資源有限的裝置：拿掉毛玻璃、大光暈與大陰影（見各樣式檔的 .is-lite），省下繪圖記憶體
  if (isConstrained()) {
    document.documentElement.classList.add('is-lite');
  }
  const canvas = document.getElementById('hero-field');
  if (canvas) {
    createField(canvas);
  }
  bindShortcuts();
})(typeof self !== 'undefined' ? self : this);
