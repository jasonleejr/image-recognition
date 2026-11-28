'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const guard = require('../js/core/crashguard');

/** 和 localStorage 一樣的介面，資料放在 Map 裡。 */
function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    raw: data,
  };
}

/** 每個操作都丟錯（例如瀏覽器封鎖了儲存空間）。 */
const brokenStorage = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('blocked');
  },
  removeItem() {
    throw new Error('blocked');
  },
};

const LOAD_GPU = Object.freeze({ kind: 'load', model: 'D-FINE-M', device: 'webgpu' });
const INFER_CPU = Object.freeze({ kind: 'infer', model: 'D-FINE-M', device: 'wasm' });

test('begin 之後沒有 end 就重新載入：recover 讀得到中斷在哪一步，而且只讀得到一次', () => {
  const storage = memoryStorage();
  assert.equal(guard.begin(storage, LOAD_GPU, 1000), true);
  assert.deepEqual(guard.recover(storage, 2000), LOAD_GPU);
  assert.equal(guard.recover(storage, 2001), null);
});

test('正常做完（end）或分頁正常關閉時清掉的紀錄，不算當機', () => {
  const storage = memoryStorage();
  guard.begin(storage, INFER_CPU, 1000);
  guard.end(storage);
  assert.equal(guard.recover(storage, 1500), null);
});

test('太久以前的紀錄不算（使用者隔天才回來，不是剛剛當掉）', () => {
  const storage = memoryStorage();
  guard.begin(storage, LOAD_GPU, 1000);
  assert.equal(guard.recover(storage, 1000 + guard.STALE_MS + 1), null);
});

test('儲存的內容壞掉時當作沒有紀錄，不會丟錯', () => {
  const storage = memoryStorage();
  storage.setItem(guard.PENDING_KEY, '{這不是 JSON');
  assert.equal(guard.recover(storage, 1000), null);
  storage.setItem(guard.PENDING_KEY, JSON.stringify({ step: { kind: 'load' }, at: 10 }));
  assert.equal(guard.recover(storage, 20), null);
});

test('瀏覽器不讓寫入儲存空間時，所有操作都不會丟錯，只是沒有保護', () => {
  assert.equal(guard.begin(brokenStorage, LOAD_GPU, 1000), false);
  assert.doesNotThrow(() => guard.end(brokenStorage));
  assert.equal(guard.recover(brokenStorage, 1000), null);
  assert.deepEqual(guard.readPolicy(brokenStorage, 1000), guard.DEFAULT_POLICY);
  assert.doesNotThrow(() => guard.writePolicy(brokenStorage, { forceCpu: true, askFirst: true }, 1000));
  assert.equal(guard.begin(null, LOAD_GPU, 1000), false);
});

test('begin 只接受合法的步驟', () => {
  const storage = memoryStorage();
  assert.throws(() => guard.begin(storage, { kind: 'train', model: 'x', device: 'wasm' }, 1), TypeError);
  assert.throws(() => guard.begin(storage, { kind: 'load', model: '', device: 'wasm' }, 1), TypeError);
  assert.throws(() => guard.begin(storage, { kind: 'load', model: 'x', device: 'cuda' }, 1), TypeError);
});

test('nextPolicy：在顯示卡上當掉就改用 CPU；在 CPU 上也當掉，之後每次下載模型前先問', () => {
  const afterGpu = guard.nextPolicy(guard.DEFAULT_POLICY, LOAD_GPU);
  assert.deepEqual(afterGpu, { forceCpu: true, askFirst: false });
  const afterCpu = guard.nextPolicy(afterGpu, INFER_CPU);
  assert.deepEqual(afterCpu, { forceCpu: true, askFirst: true });
  assert.ok(Object.isFrozen(afterCpu));
  assert.deepEqual(guard.DEFAULT_POLICY, { forceCpu: false, askFirst: false }, '不能改到原本的物件');
});

test('readPolicy / writePolicy 存得進去也讀得回來；內容不合法時用預設值', () => {
  const storage = memoryStorage();
  assert.deepEqual(guard.readPolicy(storage, 1000), guard.DEFAULT_POLICY);
  guard.writePolicy(storage, { forceCpu: true, askFirst: false }, 1000);
  assert.deepEqual(guard.readPolicy(storage, 2000), { forceCpu: true, askFirst: false });
  storage.setItem(guard.POLICY_KEY, JSON.stringify({ forceCpu: 'yes', askFirst: 1, at: 1000 }));
  assert.deepEqual(guard.readPolicy(storage, 2000), guard.DEFAULT_POLICY);
  storage.setItem(guard.POLICY_KEY, JSON.stringify({ forceCpu: true, askFirst: true }));
  assert.deepEqual(guard.readPolicy(storage, 2000), guard.DEFAULT_POLICY, '沒有時間戳的舊格式不算');
});

test('readPolicy：改用 CPU 的決定 7 天後失效，誤判一次不會永遠關掉顯示卡', () => {
  const storage = memoryStorage();
  guard.writePolicy(storage, { forceCpu: true, askFirst: true }, 1000);
  assert.deepEqual(guard.readPolicy(storage, 1000 + guard.POLICY_TTL_MS), { forceCpu: true, askFirst: true });
  assert.deepEqual(guard.readPolicy(storage, 1000 + guard.POLICY_TTL_MS + 1), guard.DEFAULT_POLICY);
  assert.equal(guard.POLICY_TTL_MS, 7 * 24 * 60 * 60 * 1000);
});

test('crashMessage：說明是哪個模型、哪一步，以及之後會怎麼做', () => {
  const gpuText = guard.crashMessage(LOAD_GPU, { forceCpu: true, askFirst: false });
  assert.match(gpuText, /D-FINE-M/);
  assert.match(gpuText, /載入/);
  assert.match(gpuText, /顯示卡/);
  assert.match(gpuText, /改用 CPU/);
  const cpuText = guard.crashMessage(INFER_CPU, { forceCpu: true, askFirst: true });
  assert.match(cpuText, /辨識/);
  assert.match(cpuText, /先問你/);
  assert.match(cpuText, /其他分頁/);
});
