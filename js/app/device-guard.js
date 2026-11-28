/**
 * 這台裝置的狀況，以及「上次跳掉」保護（開頁時判斷一次；models.js 載入時讀取，所以要比它先載入）。
 *
 *  - constrained：手機、平板或記憶體 4 GB 以下（catalog.isConstrainedDevice）。
 *  - appleMobile：iPhone、iPad（catalog.isAppleMobile）。
 *  - 「上次跳掉」保護只在 constrained 的裝置上啟用（見 js/core/crashguard.js）：載入模型、辨識之前先記一筆，
 *    分頁被系統關掉後，下次開頁就改用更省記憶體的做法（safety），並用 lastCrashMessage 告訴使用者。
 *    瀏覽器封鎖儲存空間時就不保護。
 *    「正在做什麼」放 sessionStorage（每個分頁各一份、重新載入後還在，不會把另一個分頁正在載入誤判成當機），
 *    「之後怎麼做」的決定放 localStorage（整個網站共用，7 天後失效）。
 */
(function (root) {
  'use strict';

  const { catalog, crashguard } = root.VisionCore;

  /** 攝影機連續辨識同一個模型時，隔多久才重寫一次紀錄（只是更新時間）。 */
  const RECORD_REFRESH_MS = 60 * 1000;

  const constrained = catalog.isConstrainedDevice({
    uaMobile: navigator.userAgentData ? navigator.userAgentData.mobile : undefined,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    deviceMemory: navigator.deviceMemory,
  });
  const appleMobile = catalog.isAppleMobile({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints });

  /** @param {'sessionStorage'|'localStorage'} name */
  function guardStorage(name) {
    if (!constrained) {
      return null;
    }
    try {
      return root[name] || null;
    } catch (error) {
      return null;
    }
  }
  const pendingStorage = () => guardStorage('sessionStorage');
  const policyStorage = () => guardStorage('localStorage');

  // 上次是不是在載入模型或辨識到一半時被系統關掉？是的話這次改用更省記憶體的做法。
  const startedAt = Date.now();
  const lastCrash = crashguard.recover(pendingStorage(), startedAt);
  const savedPolicy = crashguard.readPolicy(policyStorage(), startedAt);
  const safety = lastCrash ? crashguard.nextPolicy(savedPolicy, lastCrash) : savedPolicy;
  if (lastCrash) {
    crashguard.writePolicy(policyStorage(), safety, startedAt);
  }

  let guardDepth = 0;
  /** 目前記的是哪一步、什麼時候寫的。 */
  let recorded = { key: '', at: 0 };

  function clearPending() {
    crashguard.end(pendingStorage());
    recorded = { key: '', at: 0 };
  }

  /**
   * 在 work 執行期間留下「正在做什麼」的紀錄；如果分頁在這期間被系統關掉，下次開頁時 crashguard.recover 會讀到它。
   * 載入做完（而且沒有其他事在做）就清掉；辨識的紀錄留著給下一張用，攝影機暫停（markIdle）、
   * 分頁離開或切到背景時才清。同時有好幾件事在做時（例如換模式時上一張還在辨識），全部做完才清。
   * @template T
   * @param {{ kind: 'load'|'infer', model: string, device: 'webgpu'|'wasm' }} step
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function guarded(step, work) {
    const key = `${step.kind}|${step.model}|${step.device}`;
    const now = Date.now();
    guardDepth += 1;
    // 攝影機連續辨識同一個模型時，不必每一張都寫一次儲存空間；隔一段時間更新一次時間就好
    if (key !== recorded.key || now - recorded.at > RECORD_REFRESH_MS) {
      crashguard.begin(pendingStorage(), step, now);
      recorded = { key, at: now };
    }
    try {
      return await work();
    } finally {
      guardDepth -= 1;
      if (guardDepth === 0 && step.kind === 'load') {
        clearPending();
      }
    }
  }

  /** 攝影機暫停、換影像來源時呼叫：沒有任何載入或辨識在進行，就清掉紀錄，之後閒置時被系統收掉不會誤判。 */
  function markIdle() {
    if (guardDepth === 0) {
      clearPending();
    }
  }

  /** @returns {string | null} 上次被系統關掉的說明；這次開頁沒有偵測到就是 null */
  function lastCrashMessage() {
    return lastCrash ? crashguard.crashMessage(lastCrash, safety) : null;
  }

  // 使用者自己關掉分頁、離開頁面或切到別的 App 時清掉紀錄（系統因記憶體不足強制關掉前景分頁時不會觸發）。
  // 切到背景也清：iOS 常把背景分頁收掉，回來時重新載入，那不是辨識造成的，不能誤判。
  root.addEventListener('pagehide', clearPending);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearPending();
    }
  });

  root.VisionApp = Object.assign({}, root.VisionApp, {
    deviceGuard: Object.freeze({ constrained, appleMobile, safety, guarded, markIdle, lastCrashMessage }),
  });
})(self);
