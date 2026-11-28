import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createGeminiAdapter, buildGeminiRequest, toGeminiError, extractGeminiImage, GEMINI_BASE } from '../js/engines/gemini.js';
import { createCloudflareAdapter, buildCfRequest, sizeForAspect, toCfError } from '../js/engines/cloudflare.js';
import { withRetry } from '../js/queue.js';
import worker from '../worker/cf-image-proxy.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const jsonRes = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

// ───────── Gemini ─────────

test('gemini: 키는 x-goog-api-key 헤더로만 보내고 비율을 imageConfig에 넣는다', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonRes(200, { candidates: [{ content: { parts: [{ text: '여기 있어요' }, { inlineData: { mimeType: 'image/png', data: PNG_1PX } }] } }] });
  };
  const out = await createGeminiAdapter({ getKey: () => 'AIza-secret', fetchImpl }).generate({ model: 'gemini-2.5-flash-image', prompt: 'p', aspect: '9:16' });
  assert.equal(calls[0].url, `${GEMINI_BASE}/models/gemini-2.5-flash-image:generateContent`);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIza-secret');
  assert.ok(!calls[0].url.includes('AIza') && !calls[0].url.includes('key='), '주소에 키 없음');
  assert.ok(!calls[0].init.body.includes('AIza'));
  assert.deepEqual(JSON.parse(calls[0].init.body).generationConfig.imageConfig, { aspectRatio: '9:16' });
  assert.equal(out.blob.type, 'image/png');
  assert.equal(out.costUsd, null, '비용은 앱이 장당 단가로 기록');
  assert.equal(out.sentAspect, '9:16');
});

test('gemini: 요청 본문과 응답 해석', () => {
  assert.deepEqual(buildGeminiRequest({ prompt: 'a', aspect: '1:1' }).contents, [{ role: 'user', parts: [{ text: 'a' }] }]);
  assert.equal(extractGeminiImage({ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/jpeg', data: 'x' } }] } }] }).mime, 'image/jpeg');
  assert.throws(() => extractGeminiImage({ promptFeedback: { blockReason: 'SAFETY' } }), (e) => e.code === 'blocked' && /안전 기준/.test(e.message));
  assert.throws(() => extractGeminiImage({ candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [{ text: 'no' }] } }] }), (e) => e.code === 'no-image' && !e.retryable);
});

test('gemini: 오류를 쉬운 말로, 기다려도 안 풀리는 429는 재시도하지 않는다', () => {
  const badKey = toGeminiError(400, JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }));
  assert.equal(badKey.code, 'bad-key');
  assert.equal(toGeminiError(429, JSON.stringify({ error: { message: 'Quota exceeded' } })).retryable, true);
  const zero = toGeminiError(429, JSON.stringify({ error: { message: 'Quota exceeded for metric ... limit: 0, model: gemini-2.5-flash-image' } }));
  assert.equal(zero.retryable, false);
  assert.match(zero.message, /결제/);
  assert.equal(toGeminiError(404).code, 'gm-model');
  assert.equal(toGeminiError(503).retryable, true);
});

test('gemini: 차단되면 한 번만 보내고 재시도하지 않는다', async () => {
  let posts = 0;
  const fetchImpl = async () => { posts++; return jsonRes(200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }); };
  const a = createGeminiAdapter({ getKey: () => 'k', fetchImpl });
  await assert.rejects(withRetry(() => a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), { sleep: async () => {} }), (e) => e.code === 'blocked');
  assert.equal(posts, 1);
});

test('gemini: 키가 없으면 요청을 보내지 않는다', async () => {
  let called = false;
  await assert.rejects(createGeminiAdapter({ getKey: () => null, fetchImpl: async () => { called = true; } }).generate({ model: 'm', prompt: 'p' }), (e) => e.code === 'no-key');
  assert.equal(called, false);
});

test('gemini: 이미지 모델 ID 목록', async () => {
  const fetchImpl = async () => jsonRes(200, { models: [
    { name: 'models/gemini-2.5-flash-image', displayName: 'Nano Banana', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/imagen-4', supportedGenerationMethods: ['predict'] },
  ] });
  assert.deepEqual(await createGeminiAdapter({ getKey: () => 'k', fetchImpl }).listImageModels(), [{ id: 'gemini-2.5-flash-image', label: 'Nano Banana' }]);
});

// ───────── Cloudflare (앱 쪽) ─────────

test('cloudflare: schnell은 정사각형, FLUX.2는 약 1MP 너비·높이', () => {
  assert.deepEqual(buildCfRequest({ model: 'm', prompt: 'p', aspect: '9:16', squareOnly: true }), { body: { model: 'm', prompt: 'p', steps: 4 }, sentAspect: '1:1' });
  const r = buildCfRequest({ model: 'm', prompt: 'p', aspect: '16:9', squareOnly: false });
  assert.equal(r.sentAspect, '16:9');
  assert.equal(r.body.width % 16, 0);
  assert.equal(r.body.height % 16, 0);
  assert.ok(Math.abs(r.body.width / r.body.height - 16 / 9) < 0.03);
  assert.deepEqual(sizeForAspect('1:1'), { width: 1024, height: 1024 });
});

test('cloudflare: 토큰은 Authorization 헤더로만, base64 JSON과 이미지 응답을 모두 받는다', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return calls.length === 1 ? jsonRes(200, { image: '/9j/4AAQ' }) : new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/png' } });
  };
  const a = createCloudflareAdapter({ getKey: () => 'tok-secret', getWorkerUrl: () => 'https://w.example.workers.dev', fetchImpl });
  const one = await a.generate({ model: '@cf/black-forest-labs/flux-1-schnell', prompt: 'p', aspect: '1:1', squareOnly: true });
  assert.equal(calls[0].url, 'https://w.example.workers.dev');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-secret');
  assert.ok(!calls[0].init.body.includes('tok-secret'));
  assert.equal(one.mime, 'image/jpeg');
  assert.equal(one.costUsd, 0);
  const two = await a.generate({ model: '@cf/black-forest-labs/flux-2-klein-4b', prompt: 'p', aspect: '3:4', squareOnly: false });
  assert.equal(two.mime, 'image/png');
});

test('cloudflare: 주소나 토큰이 없으면 요청하지 않는다', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; };
  await assert.rejects(createCloudflareAdapter({ getKey: () => 't', getWorkerUrl: () => '', fetchImpl }).generate({ model: 'm', prompt: 'p' }), (e) => e.code === 'cf-setup');
  await assert.rejects(createCloudflareAdapter({ getKey: () => null, getWorkerUrl: () => 'https://w', fetchImpl }).generate({ model: 'm', prompt: 'p' }), (e) => e.code === 'no-key');
  assert.equal(called, false);
});

test('cloudflare: 오늘 한도 초과는 재시도하지 않고 오전 9시 초기화를 알려 준다', async () => {
  let posts = 0;
  const fetchImpl = async () => { posts++; return jsonRes(429, { error: '3036: daily free allocation', code: 'cf-quota' }); };
  const a = createCloudflareAdapter({ getKey: () => 't', getWorkerUrl: () => 'https://w', fetchImpl });
  await assert.rejects(withRetry(() => a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), { sleep: async () => {} }), (e) => e.code === 'cf-quota' && /오전 9시/.test(e.message));
  assert.equal(posts, 1);
  assert.equal(toCfError(401).code, 'bad-key');
  assert.equal(toCfError(403, JSON.stringify({ code: 'cf-paid-only', error: 'x' })).code, 'cf-paid-only');
  assert.equal(toCfError(500, JSON.stringify({ code: 'no-token' })).code, 'cf-setup');
  assert.equal(toCfError(503).retryable, true);
});

test('cloudflare: 연결 확인은 이 앱용 Worker인지까지 본다', async () => {
  const ok = createCloudflareAdapter({ getKey: () => 't', getWorkerUrl: () => 'https://w', fetchImpl: async () => jsonRes(200, { ok: true, service: 'pnc-cf-image-proxy' }) });
  assert.equal((await ok.checkConnection()).ok, true);
  const other = createCloudflareAdapter({ getKey: () => 't', getWorkerUrl: () => 'https://w', fetchImpl: async () => new Response('Hello World!') });
  assert.equal((await other.checkConnection()).ok, false);
});

// ───────── Worker ─────────

const ORIGIN = 'http://localhost:8000';
function workerReq(method, { token = 'Bearer s3cret', origin = ORIGIN, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = token;
  if (origin) headers.Origin = origin;
  return new Request('https://w.example.workers.dev/', { method, headers, body: body ? JSON.stringify(body) : undefined });
}
const env = (ai, extra = {}) => ({ APP_TOKEN: 's3cret', ALLOWED_ORIGINS: `https://me.github.io, ${ORIGIN}`, AI: ai, ...extra });

test('worker: 허용한 주소·토큰만 통과하고, APP_TOKEN이 없으면 열지 않는다', async () => {
  const ai = { run: async () => ({ image: 'abc' }) };
  const pre = await worker.fetch(workerReq('OPTIONS'), env(ai));
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal((await worker.fetch(workerReq('GET', { origin: 'https://evil.example' }), env(ai))).status, 403);
  assert.equal((await worker.fetch(workerReq('GET', { token: 'Bearer nope' }), env(ai))).status, 401);
  assert.equal((await worker.fetch(workerReq('GET', { token: 'Bearer undefined' }), env(ai, { APP_TOKEN: undefined }))).status, 500, '"Bearer undefined"로 열리지 않음');
  const ping = await worker.fetch(workerReq('GET'), env(ai));
  assert.equal(ping.status, 200);
  assert.equal((await ping.json()).service, 'pnc-cf-image-proxy');
});

test('worker: FLUX 모델만, schnell은 steps로, FLUX.2는 멀티파트로 부른다', async () => {
  const seen = [];
  const ai = { run: async (model, input) => { seen.push({ model, input }); return { image: '/9j/xyz' }; } };
  assert.equal((await worker.fetch(workerReq('POST', { body: { model: '@cf/meta/llama-3', prompt: 'p' } }), env(ai))).status, 400);
  assert.equal((await worker.fetch(workerReq('POST', { body: { prompt: 'x'.repeat(2049) } }), env(ai))).status, 400);
  const r1 = await worker.fetch(workerReq('POST', { body: { model: '@cf/black-forest-labs/flux-1-schnell', prompt: 'cat', steps: 99 } }), env(ai));
  assert.deepEqual(await r1.json(), { image: '/9j/xyz' });
  assert.deepEqual(seen[0].input, { prompt: 'cat', steps: 8 });
  await worker.fetch(workerReq('POST', { body: { model: '@cf/black-forest-labs/flux-2-klein-4b', prompt: 'dog', width: 880, height: 1184 } }), env(ai));
  assert.match(seen[1].input.multipart.contentType, /^multipart\/form-data; boundary=/);
  assert.ok(seen[0].input.multipart === undefined);
});

test('worker: Workers AI 오류를 상태 코드로 바꾼다', async () => {
  const fail = (msg) => ({ run: async () => { throw new Error(msg); } });
  const q = await worker.fetch(workerReq('POST', { body: { prompt: 'p' } }), env(fail('AiError: 3036: You have used up your daily free allocation of 10,000 neurons')));
  assert.equal(q.status, 429);
  assert.equal((await q.json()).code, 'cf-quota');
  const paid = await worker.fetch(workerReq('POST', { body: { prompt: 'p' } }), env(fail('5035: requires Workers Paid')));
  assert.equal(paid.status, 403);
});

// ───────── 검토 반영: 요청을 보낸 뒤의 실패 ─────────

test('보낸 뒤 연결이 끊기면 다시 보내지 않고 청구 가능성을 알린다(OpenRouter·Gemini)', async () => {
  const { createOpenRouterAdapter } = await import('../js/engines/openrouter.js');
  for (const make of [
    (f) => createOpenRouterAdapter({ getKey: () => 'k', fetchImpl: f }),
    (f) => createGeminiAdapter({ getKey: () => 'k', fetchImpl: f }),
  ]) {
    let posts = 0;
    const a = make(async () => { posts++; throw new TypeError('Failed to fetch'); });
    await assert.rejects(withRetry(() => a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), { sleep: async () => {} }),
      (e) => e.code === 'network' && e.charged === true && e.retryable === false);
    assert.equal(posts, 1);
  }
});

test('오프라인이면 요청이 나가지 않았으므로 다시 시도한다', async () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
  try {
    const a = createGeminiAdapter({ getKey: () => 'k', fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    await assert.rejects(a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), (e) => e.retryable === true && !e.charged);
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc); else delete globalThis.navigator;
  }
});

test('생성 중 취소하면 예상 금액을 사용량에 넣도록 charged로 알린다', async () => {
  const ctrl = new AbortController();
  const fetchImpl = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  const p = createGeminiAdapter({ getKey: () => 'k', fetchImpl }).generate({ model: 'm', prompt: 'p', aspect: '1:1' }, ctrl.signal);
  ctrl.abort();
  await assert.rejects(p, (e) => e.code === 'aborted' && e.charged === true);
});

test('cloudflare: cf-quota 표시가 없는 429는 하루 한도로 보지 않고 다시 시도한다', () => {
  const plain = toCfError(429, 'Too Many Requests');
  assert.equal(plain.code, 'cf-busy');
  assert.equal(plain.retryable, true);
  assert.ok(!plain.quotaConfirmed);
  assert.equal(toCfError(429, JSON.stringify({ code: 'cf-quota' })).quotaConfirmed, true);
  assert.equal(toCfError(502, JSON.stringify({ code: 'cf-no-image' })).retryable, false);
});

test('worker: null 본문은 400, FLUX.2 크기는 2048 이하로 자른다', async () => {
  const seen = [];
  const ai = { run: async (model, input) => { seen.push(input); return { image: 'x' }; } };
  const nullBody = new Request('https://w/', { method: 'POST', headers: { Authorization: 'Bearer s3cret', Origin: ORIGIN }, body: 'null' });
  assert.equal((await worker.fetch(nullBody, env(ai))).status, 400);
  const r = await worker.fetch(workerReq('POST', { body: { model: '@cf/black-forest-labs/flux-2-klein-4b', prompt: 'p', width: 99999, height: 10 } }), env(ai));
  assert.equal(r.status, 200);
  const form = await new Response(seen[0].multipart.body, { headers: { 'Content-Type': seen[0].multipart.contentType } }).formData();
  assert.equal(form.get('width'), '2048');
  assert.equal(form.get('height'), '256');
});

test('cloudflare: 안전 필터(8007·3030·NSFW)는 길이 문제가 아니라 필터로 안내하고 재시도하지 않는다', async () => {
  const old = toCfError(400, JSON.stringify({ error: '8007: Input prompt contains NSFW content.', code: 'cf-input' }));
  assert.equal(old.code, 'cf-nsfw');
  assert.equal(old.retryable, false);
  assert.match(old.message, /안전 필터/);
  assert.doesNotMatch(old.message, /2,048자/);
  const fail = { run: async () => { throw new Error('AiError: Input prompt contains NSFW content (8007)'); } };
  const res = await worker.fetch(workerReq('POST', { body: { prompt: 'p' } }), env(fail));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'cf-nsfw');
});

test('cloudflare: 4006(하루 한도 소진)도 한도 끝으로 본다', () => {
  const e = toCfError(500, JSON.stringify({ error: 'AiError: 4006: you have used up your daily free allocation', code: 'cf-error' }));
  assert.equal(e.code, 'cf-quota');
  assert.equal(e.quotaConfirmed, true);
  assert.equal(e.retryable, false);
});
