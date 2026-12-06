const test = require('node:test');
const assert = require('node:assert/strict');
const { proofread, extractJson, LlmError } = require('../lib/llm');

test('extractJson strips fences and preamble', () => {
  assert.deepEqual(extractJson('はい\n```json\n{"learning":"a","homework":"b"}\n```'), { learning: 'a', homework: 'b' });
});

test('extractJson throws LlmError on garbage', () => {
  assert.throws(() => extractJson('nope'), LlmError);
});

test('proofread sends session header, UA, model and parses result', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"learning":"x\\ny\\nz","homework":"h"}' } }], usage: { total_tokens: 5 } }) };
  };
  const r = await proofread({ student: 'サンプル太郎', subject: '数学', memo: 'm', homeworkMemo: 'h', sessionId: 'EV1' }, { fetchImpl, apiKey: 'k', model: 'deepseek-v4.1-flash' });
  assert.equal(seen.url, 'https://opencode.ai/inference/go/v1/chat/completions');
  assert.equal(seen.opts.headers['x-opencode-session'], 'report-EV1');
  assert.equal(seen.opts.headers['User-Agent'], 'classroom-report-tool/1.0');
  assert.equal(seen.opts.headers.Authorization, 'Bearer k');
  assert.equal(JSON.parse(seen.opts.body).model, 'deepseek-v4.1-flash');
  assert.equal(r.learning, 'x\ny\nz'); assert.equal(r.homework, 'h');
});

test('proofread times out with LlmError', async () => {
  // a real hung socket keeps the event loop alive; emulate that with a ref'd timer (Node 22's AbortSignal.timeout is unref'd)
  const fetchImpl = (url, opts) => new Promise((_, rej) => {
    const keep = setTimeout(() => {}, 5000);
    opts.signal.addEventListener('abort', () => { clearTimeout(keep); rej(opts.signal.reason); });
  });
  await assert.rejects(proofread({ student: 'a', subject: 'b', memo: 'm', homeworkMemo: '', sessionId: 'x' }, { fetchImpl, apiKey: 'k', timeoutMs: 50 }), LlmError);
});

test('proofread maps HTTP error to LlmError', async () => {
  const fetchImpl = async () => ({ ok: false, status: 429, json: async () => ({ error: { message: 'rate' } }) });
  await assert.rejects(proofread({ student: 'a', subject: 'b', memo: 'm', homeworkMemo: '', sessionId: 'x' }, { fetchImpl, apiKey: 'k' }), LlmError);
});
