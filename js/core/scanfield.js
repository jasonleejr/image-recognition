/**
 * 開頭「辨識掃描場」動畫用的純計算：可重現的亂數、粒子分布、掃描光帶亮度、鎖定框。
 * 這裡不碰畫布也不碰 DOM，繪製在 js/app/hero.js。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { scanfield: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_POINTS = 1000;
  const MIN_POINTS = 60;
  const MAX_FIELD_POINTS = 360;
  const AREA_PER_POINT = 1400; // 每 1400 平方像素放一個點
  const CONSTRAINED_SHARE = 0.5; // 手機與低記憶體裝置只畫一半的點
  const CLUSTER_SHARE = 0.78; // 78% 的點聚在中央的鏡頭形狀裡，其餘散在四周
  const CLUSTER_RADIUS = 0.4; // 中央聚集區的半徑：短邊的 40%
  const CLUSTER_STRETCH_X = 1.18;
  const CLUSTER_STRETCH_Y = 0.86;
  const BOX_MARGIN = 0.08;
  const BOX_MIN_SIDE = 0.2;
  const BOX_SIDE_RANGE = 0.16;
  const SCORE_MIN = 0.8;
  const SCORE_RANGE = 0.19;
  const TWO_PI = Math.PI * 2;

  // 白點為主，紫、琥珀、青三色只用來點綴
  const TONE_STEPS = Object.freeze([
    Object.freeze({ upTo: 0.7, tone: 'ink' }),
    Object.freeze({ upTo: 0.84, tone: 'violet' }),
    Object.freeze({ upTo: 0.94, tone: 'amber' }),
    Object.freeze({ upTo: 1, tone: 'teal' }),
  ]);

  function assertPositive(value, label) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`${label}必須是正數`);
    }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /**
   * 可重現的亂數產生器（mulberry32）：同一個種子每次都畫出同一片點陣，測試也能固定結果。
   * @param {number} seed
   * @returns {() => number} 每次呼叫回傳 [0, 1) 之間的數
   */
  function createRandom(seed) {
    if (typeof seed !== 'number' || !Number.isFinite(seed)) {
      throw new TypeError('亂數種子必須是有限的數字');
    }
    let state = Math.floor(seed) >>> 0;
    return function next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pickTone(value) {
    return TONE_STEPS.find((step) => value < step.upTo).tone;
  }

  function clusteredPoint(width, height, random) {
    const radius = Math.min(width, height) * CLUSTER_RADIUS * Math.sqrt(random());
    const angle = random() * TWO_PI;
    return {
      x: width / 2 + Math.cos(angle) * radius * CLUSTER_STRETCH_X,
      y: height / 2 + Math.sin(angle) * radius * CLUSTER_STRETCH_Y,
      size: 1 + random() * 1.6,
    };
  }

  function ambientPoint(width, height, random) {
    return { x: random() * width, y: random() * height, size: 0.6 + random() * 1 };
  }

  /**
   * 產生一片點陣：大部分聚在中央的鏡頭形狀裡，少數散在四周當背景。
   * @param {{ width: number, height: number, count: number, random: () => number }} options
   * @returns {ReadonlyArray<{ x: number, y: number, size: number, phase: number, tone: string }>}
   */
  function buildField({ width, height, count, random }) {
    assertPositive(width, '寬度');
    assertPositive(height, '高度');
    if (!Number.isInteger(count) || count < 1 || count > MAX_POINTS) {
      throw new RangeError(`點數必須是 1 到 ${MAX_POINTS} 之間的整數`);
    }
    if (typeof random !== 'function') {
      throw new TypeError('random 必須是會回傳 0 到 1 之間數字的函式');
    }
    const points = Array.from({ length: count }, () => {
      const base = random() < CLUSTER_SHARE ? clusteredPoint(width, height, random) : ambientPoint(width, height, random);
      return Object.freeze({
        x: clamp(base.x, 0, width),
        y: clamp(base.y, 0, height),
        size: base.size,
        phase: random() * TWO_PI,
        tone: pickTone(random()),
      });
    });
    return Object.freeze(points);
  }

  /**
   * 把相鄰的點連成網格（像關鍵點偵測的骨架）：由近到遠挑，距離超過 maxDistance 不連，
   * 每個點最多 maxLinks 條線，避免中央糊成一團。畫面大小改變時算一次就好。
   * @param {ReadonlyArray<{ x: number, y: number }>} points
   * @param {number} maxDistance
   * @param {number} maxLinks
   * @returns {ReadonlyArray<ReadonlyArray<number>>} 每一項是 [i, j]，i < j
   */
  function linkNeighbors(points, maxDistance, maxLinks) {
    assertPositive(maxDistance, '連線距離');
    if (!Number.isInteger(maxLinks) || maxLinks < 1) {
      throw new RangeError('每個點的連線上限必須是正整數');
    }
    const candidates = [];
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const distance = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
        if (distance <= maxDistance) {
          candidates.push({ i, j, distance });
        }
      }
    }
    candidates.sort((a, b) => a.distance - b.distance || a.i - b.i || a.j - b.j);
    const degree = new Array(points.length).fill(0);
    const links = [];
    for (const { i, j } of candidates) {
      if (degree[i] < maxLinks && degree[j] < maxLinks) {
        degree[i] += 1;
        degree[j] += 1;
        links.push(Object.freeze([i, j]));
      }
    }
    return Object.freeze(links);
  }

  /**
   * 掃描線經過時，點的亮度：在線上是 1，離開 band 像素就是 0，中間線性變化。
   * @param {number} y 點的縱座標
   * @param {number} scanY 掃描線的縱座標
   * @param {number} band 光帶半寬（像素）
   * @returns {number}
   */
  function scanGlow(y, scanY, band) {
    assertPositive(band, '光帶寬度');
    return Math.max(0, 1 - Math.abs(y - scanY) / band);
  }

  /**
   * 隨機挑一塊區域當作「鎖定的物體」：框完整落在畫面內（四周留 8% 邊），附上標籤與信心分數。
   * @param {{ width: number, height: number, random: () => number, labels: string[] }} options
   * @returns {Readonly<{ x: number, y: number, w: number, h: number, label: string, score: number }>}
   */
  function lockBox({ width, height, random, labels }) {
    assertPositive(width, '寬度');
    assertPositive(height, '高度');
    if (!Array.isArray(labels) || labels.length === 0) {
      throw new RangeError('標籤清單不能是空的');
    }
    const side = Math.min(width, height);
    const margin = side * BOX_MARGIN;
    const w = Math.min(side * (BOX_MIN_SIDE + random() * BOX_SIDE_RANGE), width - margin * 2);
    const h = Math.min(w * (0.75 + random() * 0.5), height - margin * 2);
    const x = margin + random() * Math.max(0, width - margin * 2 - w);
    const y = margin + random() * Math.max(0, height - margin * 2 - h);
    const label = labels[Math.floor(random() * labels.length)];
    const score = Math.round((SCORE_MIN + random() * SCORE_RANGE) * 100) / 100;
    return Object.freeze({ x, y, w, h, label, score });
  }

  /**
   * 先快後慢的緩動曲線，用在鎖定框收攏的動作上；超出 0 到 1 的輸入會被夾住。
   * @param {number} t
   * @returns {number}
   */
  function easeOutCubic(t) {
    if (!(t > 0)) {
      return 0;
    }
    const clamped = Math.min(1, t);
    return 1 - (1 - clamped) ** 3;
  }

  /**
   * 依畫面面積決定要畫幾個點；手機與低記憶體裝置減半（但不少於下限），省電也不搶模型的運算。
   * @param {number} width
   * @param {number} height
   * @param {boolean} constrained
   * @returns {number}
   */
  function pointCountFor(width, height, constrained) {
    assertPositive(width, '寬度');
    assertPositive(height, '高度');
    const full = clamp(Math.round((width * height) / AREA_PER_POINT), MIN_POINTS, MAX_FIELD_POINTS);
    return constrained ? Math.max(MIN_POINTS, Math.round(full * CONSTRAINED_SHARE)) : full;
  }

  return Object.freeze({
    MAX_POINTS,
    MIN_POINTS,
    MAX_FIELD_POINTS,
    createRandom,
    buildField,
    linkNeighbors,
    scanGlow,
    lockBox,
    easeOutCubic,
    pointCountFor,
  });
});
