'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const knn = require('../js/core/knn');

function modelWithTwoClasses() {
  let model = knn.createModel();
  model = knn.addClass(model, '剪刀');
  model = knn.addClass(model, '石頭');
  const [scissors, rock] = model.classes;
  model = knn.addSample(model, scissors.id, [1, 0, 0]);
  model = knn.addSample(model, scissors.id, [0.9, 0.1, 0]);
  model = knn.addSample(model, rock.id, [0, 1, 0]);
  model = knn.addSample(model, rock.id, [0, 0.9, 0.1]);
  return model;
}

test('createModel 建立空模型', () => {
  const model = knn.createModel();
  assert.equal(model.dim, null);
  assert.deepEqual(model.classes, []);
  assert.equal(knn.totalSamples(model), 0);
  assert.equal(knn.canPredict(model), false);
});

test('addClass 新增類別並回傳新模型，不修改原模型', () => {
  const original = knn.createModel();
  const updated = knn.addClass(original, '  貓咪  ');
  assert.equal(original.classes.length, 0);
  assert.equal(updated.classes.length, 1);
  assert.equal(updated.classes[0].name, '貓咪');
  assert.deepEqual(updated.classes[0].samples, []);
});

test('addClass 每個類別有唯一的 id', () => {
  let model = knn.createModel();
  model = knn.addClass(model, 'A');
  model = knn.addClass(model, 'B');
  model = knn.removeClass(model, model.classes[0].id);
  model = knn.addClass(model, 'C');
  const ids = model.classes.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('addClass 拒絕空白、過長或重複的名稱', () => {
  const model = knn.addClass(knn.createModel(), '狗');
  assert.throws(() => knn.addClass(model, '   '), /名稱/);
  assert.throws(() => knn.addClass(model, 'x'.repeat(knn.MAX_NAME_LENGTH + 1)), /名稱/);
  assert.throws(() => knn.addClass(model, '狗'), /已經存在/);
  assert.throws(() => knn.addClass(model, 123), /名稱/);
});

test('addClass 超過類別上限時丟出錯誤', () => {
  let model = knn.createModel();
  for (let i = 0; i < knn.MAX_CLASSES; i += 1) {
    model = knn.addClass(model, `類別${i}`);
  }
  assert.throws(() => knn.addClass(model, '再一個'), /上限/);
});

test('removeClass 移除類別，最後一個樣本被移除後維度歸零', () => {
  let model = knn.addClass(knn.createModel(), 'A');
  model = knn.addSample(model, model.classes[0].id, [1, 2]);
  assert.equal(model.dim, 2);
  const removed = knn.removeClass(model, model.classes[0].id);
  assert.equal(removed.classes.length, 0);
  assert.equal(removed.dim, null);
  assert.equal(model.classes.length, 1);
});

test('addSample 會把向量正規化成長度 1', () => {
  let model = knn.addClass(knn.createModel(), 'A');
  model = knn.addSample(model, model.classes[0].id, [3, 4]);
  const [x, y] = model.classes[0].samples[0];
  assert.ok(Math.abs(x - 0.6) < 1e-9);
  assert.ok(Math.abs(y - 0.8) < 1e-9);
});

test('addSample 不修改原模型與原始向量', () => {
  const base = knn.addClass(knn.createModel(), 'A');
  const vector = [3, 4];
  const updated = knn.addSample(base, base.classes[0].id, vector);
  assert.equal(base.classes[0].samples.length, 0);
  assert.equal(updated.classes[0].samples.length, 1);
  assert.deepEqual(vector, [3, 4]);
});

test('addSample 拒絕維度不符、非數字、零向量與不存在的類別', () => {
  let model = knn.addClass(knn.createModel(), 'A');
  const id = model.classes[0].id;
  model = knn.addSample(model, id, [1, 0, 0]);
  assert.throws(() => knn.addSample(model, id, [1, 0]), /維度/);
  assert.throws(() => knn.addSample(model, id, [1, Number.NaN, 0]), /數值/);
  assert.throws(() => knn.addSample(model, id, [0, 0, 0]), /零向量/);
  assert.throws(() => knn.addSample(model, 999, [1, 0, 0]), /找不到/);
  assert.throws(() => knn.addSample(model, id, []), /數值/);
});

test('addSample 接受 Float32Array', () => {
  let model = knn.addClass(knn.createModel(), 'A');
  model = knn.addSample(model, model.classes[0].id, new Float32Array([1, 1]));
  assert.equal(model.classes[0].samples.length, 1);
  assert.ok(Array.isArray(model.classes[0].samples[0]));
});

test('類別樣本達上限後不再新增，並回傳同一個模型', () => {
  let model = knn.addClass(knn.createModel(), 'A');
  const id = model.classes[0].id;
  for (let i = 0; i < knn.MAX_SAMPLES_PER_CLASS; i += 1) {
    model = knn.addSample(model, id, [1, i + 1]);
  }
  assert.equal(knn.isClassFull(model, id), true);
  const after = knn.addSample(model, id, [1, 1]);
  assert.equal(after, model);
});

test('clearSamples 清空指定類別的樣本', () => {
  const model = modelWithTwoClasses();
  const cleared = knn.clearSamples(model, model.classes[0].id);
  assert.equal(cleared.classes[0].samples.length, 0);
  assert.equal(cleared.classes[1].samples.length, 2);
  assert.equal(model.classes[0].samples.length, 2);
});

test('predict 在沒有樣本時回傳 null', () => {
  const model = knn.addClass(knn.createModel(), 'A');
  assert.equal(knn.predict(model, [1, 0], 3), null);
});

function unit(degrees) {
  const radians = (degrees * Math.PI) / 180;
  return [Math.cos(radians), Math.sin(radians)];
}

function modelByAngles(anglesByClass) {
  return Object.entries(anglesByClass).reduce((model, [name, angles]) => {
    const withClass = knn.addClass(model, name);
    const id = withClass.classes[withClass.classes.length - 1].id;
    return angles.reduce((m, angle) => knn.addSample(m, id, unit(angle)), withClass);
  }, knn.createModel());
}

test('predict 找出最接近的類別', () => {
  const model = modelWithTwoClasses();
  const result = knn.predict(model, [0.95, 0.05, 0], 2);
  assert.equal(result.name, '剪刀');
  assert.equal(result.confidences[0].name, '剪刀');
  assert.equal(result.confidences[0].confidence, 1);
});

test('predict 的信心度是最近 k 個樣本的得票比例，總和為 1', () => {
  const model = modelByAngles({ 剪刀: [0, 10, 20], 石頭: [90, 80, 45] });
  const result = knn.predict(model, unit(25), 3);
  assert.equal(result.name, '剪刀');
  assert.ok(Math.abs(result.confidences[0].confidence - 2 / 3) < 1e-9);
  assert.ok(Math.abs(result.confidences[1].confidence - 1 / 3) < 1e-9);
  const sum = result.confidences.reduce((acc, c) => acc + c.confidence, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
});

test('predict 的 k 不會超過樣本最少的類別，避免樣本少的類別永遠輸', () => {
  const model = modelByAngles({ 少數: [0], 多數: [60, 65, 70, 75, 80] });
  const result = knn.predict(model, unit(2), 5);
  assert.equal(result.name, '少數');
  assert.equal(result.confidences[0].confidence, 1);
});

test('predict 計算 k 的上限時忽略沒有樣本的類別', () => {
  const model = knn.addClass(modelByAngles({ 甲: [0, 5, 10], 乙: [90, 85, 80] }), '空的');
  const result = knn.predict(model, unit(3), 3);
  assert.equal(result.name, '甲');
  assert.equal(result.confidences[0].confidence, 1);
});

test('predict 會列出所有類別，包括沒有得票的類別', () => {
  let model = modelWithTwoClasses();
  model = knn.addClass(model, '布');
  const result = knn.predict(model, [0, 1, 0], 1);
  assert.equal(result.name, '石頭');
  assert.equal(result.confidences.length, 3);
  assert.equal(result.confidences[2].confidence, 0);
});

test('predict 的 k 遠大於樣本數時仍能正常運作', () => {
  const model = modelWithTwoClasses();
  const result = knn.predict(model, [0, 1, 0], 50);
  assert.equal(result.name, '石頭');
  assert.equal(result.confidences[0].confidence, 1);
});

test('predict 拒絕維度不符的查詢與不合法的 k', () => {
  const model = modelWithTwoClasses();
  assert.throws(() => knn.predict(model, [1, 0], 3), /維度/);
  assert.throws(() => knn.predict(model, [1, 0, 0], 0), RangeError);
  assert.throws(() => knn.predict(model, [1, 0, 0], 2.5), RangeError);
});

test('serialize 與 deserialize 可以還原模型', () => {
  const model = modelWithTwoClasses();
  const restored = knn.deserialize(knn.serialize(model));
  assert.equal(restored.dim, 3);
  assert.deepEqual(restored.classes.map((c) => c.name), ['剪刀', '石頭']);
  assert.equal(knn.totalSamples(restored), 4);
  assert.equal(knn.predict(restored, [0, 1, 0], 3).name, '石頭');
});

test('deserialize 拒絕格式錯誤的內容', () => {
  assert.throws(() => knn.deserialize('不是 JSON'), /JSON/);
  assert.throws(() => knn.deserialize('{"format":"other","version":1}'), /格式/);
  assert.throws(() => knn.deserialize('{"format":"vision-knn","version":99,"dim":2,"classes":[]}'), /版本/);
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 2, dim: 2, classes: [{ name: 'A', samples: [[1, 2, 3]] }] })),
    /維度/,
  );
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 2, dim: 2, classes: [{ name: '', samples: [] }] })),
    /名稱/,
  );
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 2, dim: 2, classes: 'oops' })),
    /類別/,
  );
});

test('deserialize 拒絕超過上限的類別或樣本數', () => {
  const tooManyClasses = Array.from({ length: knn.MAX_CLASSES + 1 }, (_, i) => ({ name: `C${i}`, samples: [] }));
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 2, dim: 2, classes: tooManyClasses })),
    /上限/,
  );
  const tooManySamples = Array.from({ length: knn.MAX_SAMPLES_PER_CLASS + 1 }, () => [1, 0]);
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 2, dim: 2, classes: [{ name: 'A', samples: tooManySamples }] })),
    /上限/,
  );
});

test('模型會記錄特徵模型代號，匯出再匯入後保留', () => {
  let model = knn.addClass(knn.createModel('dinov3-vitb16'), 'A');
  model = knn.addSample(model, model.classes[0].id, [1, 0]);
  const restored = knn.deserialize(knn.serialize(model));
  assert.equal(restored.extractor, 'dinov3-vitb16');
});

test('withExtractor：沒有樣本時可以更換，有樣本時拒絕', () => {
  const empty = knn.addClass(knn.createModel('a'), 'A');
  const switched = knn.withExtractor(empty, 'b');
  assert.equal(switched.extractor, 'b');
  assert.equal(empty.extractor, 'a');
  assert.equal(knn.withExtractor(switched, 'b'), switched);
  const filled = knn.addSample(switched, switched.classes[0].id, [1, 0]);
  assert.throws(() => knn.withExtractor(filled, 'c'), /清空/);
  assert.throws(() => knn.createModel(''), /格式/);
});

test('deserialize 對舊版（MobileNet）模型檔給出可理解的說明', () => {
  assert.throws(
    () => knn.deserialize(JSON.stringify({ format: 'vision-knn', version: 1, dim: 2, classes: [] })),
    /舊版.*重新收集/,
  );
});
