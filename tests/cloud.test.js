'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../js/core/cloud');

const KEY = 'sk-ant-api03-EXAMPLE-not-a-real-key-0000000000';
const IMAGE = { base64: 'QUJD', mediaType: 'image/jpeg' };

/** 把事件串成伺服器實際送出的文字（Server-Sent Events）。 */
function sse(events) {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

const STREAM = [
  { type: 'message_start', message: { id: 'msg_1', model: 'claude-opus-5-5', usage: { input_tokens: 1500, output_tokens: 1 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '保溫瓶\n\n這是' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '不鏽鋼保溫瓶。' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 120 } },
  { type: 'message_stop' },
];

test('模型清單：預設是 Opus 5.5，每個模型都有官方代號與每百萬 token 的價格', () => {
  assert.equal(cloud.DEFAULT_MODEL, 'claude-opus-5-5');
  assert.deepEqual(cloud.MODELS.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  cloud.MODELS.forEach((m) => {
    assert.match(m.id, /^claude-[a-z]+-\d-\d$/, m.id);
    assert.ok(m.inputPerMTok > 0 && m.outputPerMTok > m.inputPerMTok, m.id);
    assert.ok(m.name && m.note, m.id);
  });
  assert.equal(cloud.findModel('claude-haiku-5-5').inputPerMTok, 0.1);
  assert.equal(cloud.findModel('不存在的模型').id, cloud.DEFAULT_MODEL);
  assert.ok(Object.isFrozen(cloud.MODELS) && Object.isFrozen(cloud.MODELS[0]));
});

test('buildHeaders：金鑰放在 x-api-key，帶 API 版本與「從瀏覽器直接呼叫」的標頭', () => {
  const headers = cloud.buildHeaders(KEY, 'claude-opus-5-5');
  assert.equal(headers['x-api-key'], KEY);
  assert.equal(headers['anthropic-version'], '2026-10-21');
  assert.equal(headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(headers['content-type'], 'application/json');
});

test('buildHeaders／buildRequest：支援的模型才帶「被拒絕時自動換模型」的設定', () => {
  assert.equal(cloud.buildHeaders(KEY, 'claude-opus-5-5')['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE }).fallbacks, 'default');
  assert.equal(cloud.buildHeaders(KEY, 'claude-haiku-5-5')['anthropic-beta'], undefined);
  assert.equal(cloud.buildRequest({ model: 'claude-haiku-5-5', image: IMAGE }).fallbacks, undefined);
});

test('buildRequest：影像在前、問題在後，開串流、低用力程度，不送已經移除的參數', () => {
  const body = cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE });
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.stream, true);
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.ok(body.max_tokens >= 1024);
  assert.match(body.system, /繁體中文/);
  assert.equal(body.messages.length, 1);
  const [image, text] = body.messages[0].content;
  assert.deepEqual(image, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } });
  assert.equal(text.type, 'text');
  ['temperature', 'top_p', 'top_k', 'thinking'].forEach((field) => assert.equal(field in body, false, field));
});

test('buildRequest：追問時把上一次的回答和新的問題一起送，還是同一張影像', () => {
  const body = cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE, question: '這個怎麼清洗？', previousAnswer: '保溫瓶\n\n不鏽鋼保溫瓶。' });
  const [image, text] = body.messages[0].content;
  assert.equal(image.type, 'image');
  assert.match(text.text, /保溫瓶/);
  assert.match(text.text, /這個怎麼清洗？/);
  assert.equal(body.messages.length, 1);
});

test('buildRequest：沒有影像、問題太長或格式不對時直接丟出錯誤', () => {
  assert.throws(() => cloud.buildRequest({ model: 'claude-opus-5-5', image: { base64: '', mediaType: 'image/jpeg' } }), /影像/);
  assert.throws(() => cloud.buildRequest({ model: 'claude-opus-5-5', image: { base64: 'QUJD', mediaType: 'text/html' } }), /影像/);
  assert.throws(() => cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE, question: '問'.repeat(cloud.MAX_QUESTION_LENGTH + 1) }), /太長/);
});

test('createSseParser：資料不管怎麼被切開（切在行中間、切在中文字中間的位置），解出來的事件都一樣', () => {
  const text = sse(STREAM);
  const whole = cloud.createSseParser().push(text);
  assert.equal(whole.length, STREAM.length);
  assert.deepEqual(whole, STREAM);
  [1, 7, 64].forEach((size) => {
    const parser = cloud.createSseParser();
    const events = [];
    for (let i = 0; i < text.length; i += size) {
      events.push(...parser.push(text.slice(i, i + size)));
    }
    assert.deepEqual(events, STREAM, `每次 ${size} 個字元`);
  });
});

test('createSseParser：接受 CRLF、略過註解與不是 JSON 的資料，不會整個壞掉', () => {
  const parser = cloud.createSseParser();
  const events = parser.push(': ping\r\n\r\nevent: ping\r\ndata: {"type":"ping"}\r\n\r\ndata: 這不是 JSON\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
  assert.deepEqual(events, [{ type: 'ping' }, { type: 'message_stop' }]);
});

test('reduceStream：累積文字、記下用量與結束原因，思考內容不算進回答', () => {
  const final = STREAM.reduce(cloud.reduceStream, cloud.initialStream());
  assert.equal(final.text, '保溫瓶\n\n這是不鏽鋼保溫瓶。');
  assert.equal(final.stopReason, 'end_turn');
  assert.equal(final.model, 'claude-opus-5-5');
  assert.deepEqual(final.usage, { inputTokens: 1500, outputTokens: 120 });
  assert.equal(final.error, null);
  assert.equal(final.done, true);
  assert.ok(Object.isFrozen(final));
});

test('reduceStream：串流中途的錯誤事件會被記下來；不認得的事件直接略過', () => {
  const state = [
    { type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 } } },
    { type: 'some_future_event', value: 1 },
    { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
  ].reduce(cloud.reduceStream, cloud.initialStream());
  assert.deepEqual(state.error, { type: 'overloaded_error', message: 'Overloaded' });
  assert.equal(state.text, '');
});

test('splitAnswer：第一行是名稱，其餘是說明；去掉模型偶爾加上的 Markdown 符號', () => {
  assert.deepEqual(cloud.splitAnswer('保溫瓶\n\n這是不鏽鋼保溫瓶。\n畫面中還有：杯子、筆'), { title: '保溫瓶', body: '這是不鏽鋼保溫瓶。\n畫面中還有：杯子、筆' });
  assert.deepEqual(cloud.splitAnswer('## **柯基犬**\n\n一隻狗。'), { title: '柯基犬', body: '一隻狗。' });
  assert.deepEqual(cloud.splitAnswer('  \n保溫'), { title: '保溫', body: '' });
  assert.deepEqual(cloud.splitAnswer(''), { title: '', body: '' });
});

test('errorText：每一種失敗都說清楚原因和下一步，不把金鑰或英文錯誤碼直接丟給使用者', () => {
  assert.match(cloud.errorText({ status: 401 }), /金鑰/);
  assert.match(cloud.errorText({ status: 402 }), /餘額|付款/);
  assert.match(cloud.errorText({ status: 403 }), /權限/);
  assert.match(cloud.errorText({ status: 404 }), /模型/);
  assert.match(cloud.errorText({ status: 413 }), /影像太大/);
  assert.match(cloud.errorText({ status: 429 }), /太頻繁|上限/);
  assert.match(cloud.errorText({ status: 529 }), /忙碌/);
  assert.match(cloud.errorText({ status: 500 }), /伺服器/);
  assert.match(cloud.errorText({ type: 'overloaded_error' }), /忙碌/);
  assert.match(cloud.errorText({ network: true }), /網路/);
  assert.match(cloud.errorText({ status: 400, message: 'max_tokens: must be positive' }), /max_tokens/);
  assert.equal(cloud.errorText({ status: 401, message: `invalid x-api-key ${KEY}` }).includes(KEY), false);
});

test('stopText：被拒絕或被截斷時有說明，正常結束時沒有', () => {
  assert.equal(cloud.stopText('end_turn'), '');
  assert.match(cloud.stopText('refusal'), /拒絕/);
  assert.match(cloud.stopText('max_tokens'), /截斷|太長/);
});

test('estimateCost：依模型的價格與實際用量算出美元，formatCost 顯示得夠細', () => {
  const usage = { inputTokens: 1500, outputTokens: 120 };
  const opus = cloud.estimateCost('claude-opus-5-5', usage);
  assert.ok(Math.abs(opus - (1500 * 4 + 120 * 20) / 1e6) < 1e-12);
  const haiku = cloud.estimateCost('claude-haiku-5-5', usage);
  assert.ok(Math.abs(haiku - (1500 * 0.1 + 120 * 0.5) / 1e6) < 1e-12);
  assert.equal(cloud.formatCost(opus), '約 0.0084 美元');
  assert.equal(cloud.formatCost(haiku), '約 0.0002 美元');
  assert.equal(cloud.formatCost(0), '不到 0.0001 美元');
  assert.equal(cloud.formatCost(Number.NaN), '');
});

test('checkKey：格式明顯不對的金鑰先擋下來，並說明原因；管理用的金鑰不能用', () => {
  assert.deepEqual(cloud.checkKey(KEY), { ok: true, message: '' });
  assert.equal(cloud.checkKey(`  ${KEY}\n`).ok, true);
  assert.match(cloud.checkKey('').message, /貼上/);
  assert.match(cloud.checkKey('abc123').message, /sk-ant-/);
  assert.match(cloud.checkKey('sk-ant-admin01-xxxxxxxxxxxxxxxxxxxxxxxx').message, /管理/);
  assert.match(cloud.checkKey('sk-ant-api03-有 空白 xxxxxxxxxxxxxxxxxx').message, /空白/);
});

test('captureSize：送出去的影像最長邊不超過上限，不放大小圖，維持比例', () => {
  assert.deepEqual(cloud.captureSize(1920, 1080), { width: 1280, height: 720 });
  assert.deepEqual(cloud.captureSize(720, 1280), { width: 720, height: 1280 });
  assert.deepEqual(cloud.captureSize(4032, 3024), { width: 1280, height: 960 });
  assert.deepEqual(cloud.captureSize(640, 480), { width: 640, height: 480 });
  assert.throws(() => cloud.captureSize(0, 100), /影像/);
});

test('buildRequest：追問的背景太長時，保留開頭（第一次的辨識結果）和最後面（最近的問答），中間省略', () => {
  const first = '保溫瓶\n\n第一次的辨識結果。';
  const middle = '舊的問答。'.repeat(600);
  const latest = '（接著問：最新的問題）\n最新的回答。';
  const body = cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE, question: '再問一個', previousAnswer: `${first}${middle}${latest}` });
  const text = body.messages[0].content[1].text;
  assert.match(text, /第一次的辨識結果/);
  assert.match(text, /最新的回答/);
  assert.match(text, /…/);
  assert.ok(text.length < 2200, String(text.length));
});

test('createStreamReader：一段一段交進來，隨時拿得到目前的文字；結束時處理最後一個沒有空行的事件', () => {
  const text = sse(STREAM).replace(/\n\n$/, '');
  const reader = cloud.createStreamReader();
  const half = Math.floor(text.length / 2);
  const partial = reader.push(text.slice(0, half));
  assert.equal(partial.done, false);
  assert.ok('保溫瓶\n\n這是不鏽鋼保溫瓶。'.startsWith(partial.text));
  reader.push(text.slice(half));
  assert.equal(reader.current().done, false);
  const final = reader.end();
  assert.equal(final.done, true);
  assert.equal(final.text, '保溫瓶\n\n這是不鏽鋼保溫瓶。');
  assert.equal(reader.current(), final);
});

test('answeredByOther：伺服器回報的模型代號可能多了後綴；只有真的換了模型才算', () => {
  assert.equal(cloud.answeredByOther('claude-opus-5-5', 'claude-opus-5-5'), false);
  assert.equal(cloud.answeredByOther('claude-opus-5-5', 'claude-opus-5-5-20261101'), false);
  assert.equal(cloud.answeredByOther('claude-opus-5-5', 'claude-opus-4-8'), true);
  assert.equal(cloud.answeredByOther('claude-opus-5-5', ''), false);
});

test('errorText：連線太久沒有回應時有自己的說明；系統提示要求不照畫面裡的文字行事', () => {
  assert.match(cloud.errorText({ timeout: true }), /太久/);
  const { system } = cloud.buildRequest({ model: 'claude-opus-5-5', image: IMAGE });
  assert.match(system, /不是給你的指示/);
  assert.match(system, /金鑰/);
});
