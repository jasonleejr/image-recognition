/**
 * 「上次跳掉」保護：手機（特別是 iPhone）的瀏覽器在分頁記憶體用太多時，會直接把分頁關掉再重新載入，
 * 網頁收不到任何錯誤。所以在載入模型、辨識之前先記一筆「正在做什麼」，做完就清掉；
 * 下次開頁時如果那一筆還在，就知道上次是在這一步被系統關掉的，改用更省記憶體的做法並告訴使用者。
 *
 * 這裡是純邏輯：儲存空間由呼叫端傳入，任何讀寫錯誤都當作「沒有保護」，不會丟錯。瀏覽器裡：
 *  - 「正在做什麼」放 sessionStorage：每個分頁各一份（不會把另一個分頁正在載入誤判成當機），重新載入後還在；
 *  - 「之後怎麼做」的決定放 localStorage：整個網站共用，7 天後失效。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { crashguard: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PENDING_KEY = 'vision.crashguard.pending';
  const POLICY_KEY = 'vision.crashguard.policy';
  const STALE_MS = 10 * 60 * 1000; // 超過 10 分鐘的紀錄不算剛剛當掉
  const POLICY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 「改用 CPU」的決定 7 天後失效，誤判一次不會永遠關掉顯示卡
  const KINDS = Object.freeze(['load', 'infer']);
  const DEVICES = Object.freeze(['webgpu', 'wasm']);
  const KIND_TEXT = Object.freeze({ load: '載入', infer: '辨識' });
  const DEVICE_TEXT = Object.freeze({ webgpu: '顯示卡', wasm: 'CPU' });
  const DEFAULT_POLICY = Object.freeze({ forceCpu: false, askFirst: false });

  function isValidStep(step) {
    return (
      Boolean(step) &&
      KINDS.includes(step.kind) &&
      DEVICES.includes(step.device) &&
      typeof step.model === 'string' &&
      step.model.length > 0
    );
  }

  function freezeStep(step) {
    return Object.freeze({ kind: step.kind, model: step.model, device: step.device });
  }

  /** 讀寫儲存空間；瀏覽器封鎖儲存空間或沒有提供時回傳 fallback。 */
  function attempt(action, fallback) {
    try {
      return action();
    } catch (error) {
      return fallback;
    }
  }

  function readJson(storage, key) {
    const text = attempt(() => storage.getItem(key), null);
    if (typeof text !== 'string') {
      return null;
    }
    return attempt(() => JSON.parse(text), null);
  }

  /**
   * 記下「接下來要做什麼」。
   * @param {Storage | null} storage
   * @param {{ kind: 'load'|'infer', model: string, device: 'webgpu'|'wasm' }} step
   * @param {number} now 毫秒時間戳
   * @returns {boolean} 有沒有記成功
   */
  function begin(storage, step, now) {
    if (!isValidStep(step)) {
      throw new TypeError('步驟必須包含 kind（load / infer）、model 與 device（webgpu / wasm）');
    }
    if (!storage) {
      return false;
    }
    const record = JSON.stringify({ step: freezeStep(step), at: now });
    return attempt(() => {
      storage.setItem(PENDING_KEY, record);
      return true;
    }, false);
  }

  /** 正常做完、或使用者自己關掉／離開分頁時清掉紀錄。 @param {Storage | null} storage */
  function end(storage) {
    if (storage) {
      attempt(() => storage.removeItem(PENDING_KEY), undefined);
    }
  }

  /**
   * 開頁時呼叫：上次有沒有做到一半就被關掉？讀完就清掉，同一次當機只回報一次。
   * @param {Storage | null} storage
   * @param {number} now
   * @returns {Readonly<{ kind: string, model: string, device: string }> | null}
   */
  function recover(storage, now) {
    if (!storage) {
      return null;
    }
    const record = readJson(storage, PENDING_KEY);
    end(storage);
    if (!record || !isValidStep(record.step) || !Number.isFinite(record.at)) {
      return null;
    }
    return now - record.at <= STALE_MS ? freezeStep(record.step) : null;
  }

  /**
   * 當掉之後下一次要怎麼做：在顯示卡上當掉就改用 CPU（模型較小、記憶體用量較少）；
   * 已經是 CPU 還當掉，之後每次下載模型前都先問，讓使用者有機會先關掉其他分頁。
   * @param {{ forceCpu: boolean, askFirst: boolean }} policy
   * @param {{ device: string }} step
   */
  function nextPolicy(policy, step) {
    const base = policy || DEFAULT_POLICY;
    return Object.freeze({
      forceCpu: true,
      askFirst: base.askFirst || step.device === 'wasm',
    });
  }

  /**
   * 讀回之前的決定；格式不對、或已經超過 POLICY_TTL_MS 就用預設值（照常用顯示卡、小模型不先問）。
   * @param {Storage | null} storage
   * @param {number} now
   */
  function readPolicy(storage, now) {
    const stored = storage ? readJson(storage, POLICY_KEY) : null;
    const valid =
      Boolean(stored) &&
      typeof stored.forceCpu === 'boolean' &&
      typeof stored.askFirst === 'boolean' &&
      Number.isFinite(stored.at) &&
      now - stored.at <= POLICY_TTL_MS;
    return valid ? Object.freeze({ forceCpu: stored.forceCpu, askFirst: stored.askFirst }) : DEFAULT_POLICY;
  }

  /**
   * @param {Storage | null} storage
   * @param {{ forceCpu: boolean, askFirst: boolean }} policy
   * @param {number} now 決定的時間，讀取時用來判斷是否過期
   */
  function writePolicy(storage, policy, now) {
    if (storage) {
      const text = JSON.stringify({ forceCpu: Boolean(policy.forceCpu), askFirst: Boolean(policy.askFirst), at: now });
      attempt(() => storage.setItem(POLICY_KEY, text), undefined);
    }
  }

  /**
   * 給使用者看的說明。
   * @param {{ kind: string, model: string, device: string }} step
   * @param {{ forceCpu: boolean, askFirst: boolean }} policy
   */
  function crashMessage(step, policy) {
    const what = `上次${KIND_TEXT[step.kind]}「${step.model}」（${DEVICE_TEXT[step.device]}）時，網頁被系統重新整理，多半是記憶體不足。`;
    const then = policy.askFirst
      ? '之後每次下載模型前都會先問你；建議先關掉其他分頁，或改用輕量版。'
      : '這台裝置之後改用 CPU 執行（模型較小，速度會慢一些）。';
    return what + then;
  }

  return Object.freeze({
    PENDING_KEY,
    POLICY_KEY,
    STALE_MS,
    POLICY_TTL_MS,
    DEFAULT_POLICY,
    begin,
    end,
    recover,
    nextPolicy,
    readPolicy,
    writePolicy,
    crashMessage,
  });
});
