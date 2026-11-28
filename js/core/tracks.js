/**
 * 攝影機畫面上的「框」：把模型每秒幾次的辨識結果，接成每一格都黏在物體上的框。
 *
 * 三件事：
 *  1. 兩次辨識之間，框跟著畫面上量到的移動走（shift；移動量由 js/core/motion.js 量）。
 *  2. 補上辨識花掉的時間：結果回來時，那已經是「拍下那一格」的位置了。期間每個框移動了多少都有累計（since），
 *     所以新位置 = 模型給的位置 + 拍下之後的移動（reconcile），框不會被拉回舊位置。
 *  3. 讓變化看起來順：修正量在 GLIDE_MS 內滑完、新的框淡入、消失的框淡出；
 *     模型偶爾漏掉一次時框先留著（HOLD_MS），不會一閃一閃。
 *
 * 流程（js/app/box-tracker.js）：markCapture（把畫面交給模型的那一刻）→ 每一格 shift → 結果回來 reconcile；
 * 畫面每一格用 displayed 取得要畫的框。全部是純函式，狀態不可修改，每次回傳新的狀態。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./detection'));
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { tracks: factory(root.VisionCore.detection) });
  }
})(typeof self !== 'undefined' ? self : this, function (detection) {
  'use strict';

  /** 結果回來後，框從畫面上的位置滑到修正後的位置花多久（毫秒）。 */
  const GLIDE_MS = 140;
  const FADE_IN_MS = 140;
  const FADE_OUT_MS = 220;
  /** 沒被偵測到之後，框還留多久才開始淡出：模型偶爾漏掉一次時不會閃。 */
  const HOLD_MS = 320;
  /** 新結果與舊框重疊至少這麼多（IoU）而且類別相同，才當成同一個物體。 */
  const MATCH_IOU = 0.2;
  const NO_LAG = Object.freeze([0, 0, 0, 0]);

  const clamp01 = (value) => Math.min(1, Math.max(0, value));
  const isPair = (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);

  /**
   * @typedef {{ id: number, class: string, score: number, bbox: number[], since: number[], lag: number[],
   *   lagAt: number, bornAt: number, seenAt: number, goneAt: number|null }} Track
   * bbox：現在的位置 [x, y, w, h]（原圖像素）；since：從上一次 markCapture 到現在移動了多少 [dx, dy]；
   * lag：畫面上的位置還差 bbox 多少（從 lagAt 開始在 GLIDE_MS 內滑到 0）；
   * bornAt／seenAt／goneAt：第一次出現、最後一次被偵測到、開始淡出的時間（毫秒）
   * @typedef {{ tracks: ReadonlyArray<Readonly<Track>>, nextId: number, global: number[] }} TrackState
   * global：整個畫面從上一次 markCapture 到現在移動了多少
   */

  function freezeTrack(track) {
    return Object.freeze({ ...track, bbox: Object.freeze([...track.bbox]), since: Object.freeze([...track.since]), lag: Object.freeze([...track.lag]) });
  }

  function freezeState(tracks, nextId, global) {
    return Object.freeze({ tracks: Object.freeze(tracks.map(freezeTrack)), nextId, global: Object.freeze([...global]) });
  }

  /** @returns {Readonly<TrackState>} */
  function createState() {
    return freezeState([], 1, [0, 0]);
  }

  /** 畫面上的位置：真正的位置加上還沒滑完的修正量（先快後慢）。 */
  function shownBox(track, now) {
    const left = (1 - clamp01((now - track.lagAt) / GLIDE_MS)) ** 3;
    return track.bbox.map((value, i) => value + track.lag[i] * left);
  }

  function alphaOf(track, now) {
    const fadeIn = clamp01((now - track.bornAt) / FADE_IN_MS);
    const fadeOut = track.goneAt === null ? 1 : 1 - clamp01((now - track.goneAt) / FADE_OUT_MS);
    return fadeIn * fadeOut;
  }

  const isFaded = (track, now) => track.goneAt !== null && now - track.goneAt >= FADE_OUT_MS;

  /** 把畫面交給模型的那一刻呼叫：之後的移動重新開始累計。 */
  function markCapture(state) {
    return freezeState(
      state.tracks.map((track) => ({ ...track, since: [0, 0] })),
      state.nextId,
      [0, 0],
    );
  }

  /**
   * 畫面前進了一格：每個框跟著移動。
   * @param {Readonly<TrackState>} state
   * @param {(track: Readonly<Track>) => number[] | null} shiftOf 這個框移動了多少 [dx, dy]；量不出來回傳 null
   * @param {number[]} globalShift 整個畫面移動了多少 [dx, dy]（量不出來的框跟著它走）
   */
  function shift(state, shiftOf, globalShift) {
    const whole = isPair(globalShift) ? globalShift : [0, 0];
    const moved = state.tracks.map((track) => {
      const own = shiftOf(track);
      const [dx, dy] = isPair(own) ? own : whole;
      const [x, y, w, h] = track.bbox;
      return { ...track, bbox: [x + dx, y + dy, w, h], since: [track.since[0] + dx, track.since[1] + dy] };
    });
    return freezeState(moved, state.nextId, [state.global[0] + whole[0], state.global[1] + whole[1]]);
  }

  function isDetection(d) {
    return (
      Boolean(d) &&
      typeof d.class === 'string' &&
      Number.isFinite(d.score) &&
      Array.isArray(d.bbox) &&
      d.bbox.length === 4 &&
      d.bbox.every(Number.isFinite) &&
      d.bbox[2] > 0 &&
      d.bbox[3] > 0
    );
  }

  /** 新結果配舊框：類別相同、重疊夠多，重疊多的先配，每個框最多配一次。 @returns {Map<number, number>} 結果索引 → 框索引 */
  function match(found, candidates) {
    const pairs = found.flatMap((d, i) =>
      candidates
        .map((track, j) => {
          // 結果是「拍下那一格」的位置，所以和框在那一格的位置比（現在的位置扣掉之後的移動）
          const [x, y, w, h] = track.bbox;
          const overlap = d.class === track.class ? detection.boxIou([x - track.since[0], y - track.since[1], w, h], d.bbox) : 0;
          return { i, j, overlap };
        })
        .filter((pair) => pair.overlap >= MATCH_IOU),
    );
    const usedTracks = new Set();
    const matches = new Map();
    [...pairs]
      .sort((a, b) => b.overlap - a.overlap)
      .forEach(({ i, j }) => {
        if (!matches.has(i) && !usedTracks.has(j)) {
          matches.set(i, j);
          usedTracks.add(j);
        }
      });
    return matches;
  }

  /**
   * 辨識結果回來了：更新每個框的位置，新的物體加進來，沒被偵測到的先留著、過一陣子才淡出。
   * @param {Readonly<TrackState>} state
   * @param {{ class: string, score: number, bbox: number[] }[]} detections 拍下那一格的辨識結果
   * @param {number} now 現在的時間（毫秒）
   * @returns {Readonly<TrackState>}
   */
  function reconcile(state, detections, now) {
    const found = (Array.isArray(detections) ? detections : []).filter(isDetection);
    const candidates = state.tracks.filter((track) => !isFaded(track, now));
    const matches = match(found, candidates);
    const matchedTracks = new Set(matches.values());

    const updated = found.map((d, i) => {
      const [x, y, w, h] = d.bbox;
      if (!matches.has(i)) {
        const bbox = [x + state.global[0], y + state.global[1], w, h];
        return { id: state.nextId + i, class: d.class, score: d.score, bbox, since: [...state.global], lag: NO_LAG, lagAt: now, bornAt: now, seenAt: now, goneAt: null };
      }
      const track = candidates[matches.get(i)];
      const bbox = [x + track.since[0], y + track.since[1], w, h];
      const shown = shownBox(track, now);
      return { ...track, class: d.class, score: d.score, bbox, lag: shown.map((value, k) => value - bbox[k]), lagAt: now, seenAt: now, goneAt: null };
    });
    const unseen = candidates
      .filter((_, j) => !matchedTracks.has(j))
      .map((track) => (track.goneAt === null && now - track.seenAt > HOLD_MS ? { ...track, goneAt: now } : track));
    return freezeState([...updated, ...unseen], state.nextId + found.length, state.global);
  }

  /**
   * 這一格要畫的框。
   * @param {Readonly<TrackState>} state
   * @param {number} now 現在的時間（毫秒）
   * @returns {ReadonlyArray<Readonly<{ id: number, class: string, score: number, bbox: number[], alpha: number }>>}
   */
  function displayed(state, now) {
    return Object.freeze(
      state.tracks
        .filter((track) => !isFaded(track, now))
        .map((track) =>
          Object.freeze({ id: track.id, class: track.class, score: track.score, bbox: Object.freeze(shownBox(track, now)), alpha: alphaOf(track, now) }),
        ),
    );
  }

  return Object.freeze({ GLIDE_MS, FADE_IN_MS, FADE_OUT_MS, HOLD_MS, MATCH_IOU, createState, markCapture, shift, reconcile, displayed });
});
