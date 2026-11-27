import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createOpenRouterAdapter, buildImageRequest, nearestAspect, toEngineError,
  compactCatalog, fetchCatalog, perImagePrice, isPricingFree, OR_BASE,
} from '../js/engines/openrouter.js';
import { withRetry } from '../js/queue.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function jsonRes(status, body, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

test('nearestAspect: 지원하지 않는 비율은 가장 가까운 값으로', () => {
  assert.equal(nearestAspect('9:16', ['1:1', '3:2', '2:3']), '2:3');
  assert.equal(nearestAspect('16:9', ['1:1', '3:2', '2:3']), '3:2');
  assert.equal(nearestAspect('4:3', ['1:1', '4:3']), '4:3');
  assert.equal(nearestAspect('4:3', []), '4:3');
});

test('buildImageRequest: 모델이 지원하는 값만 보낸다', () => {
  const info = { params: ['aspect_ratio', 'background', 'n', 'output_format'], aspects: ['1:1', '3:2', '2:3'] };
  assert.deepEqual(buildImageRequest({ model: 'm', prompt: 'p', aspect: '9:16', transparent: true }, info),
    { model: 'm', prompt: 'p', aspect_ratio: '2:3', n: 1, background: 'transparent', output_format: 'png' });
  assert.deepEqual(buildImageRequest({ model: 'm', prompt: 'p', aspect: '1:1', transparent: true }, { params: ['n'], aspects: [] }),
    { model: 'm', prompt: 'p', n: 1 });
  assert.deepEqual(buildImageRequest({ model: 'm', prompt: 'p', aspect: '3:4' }, undefined),
    { model: 'm', prompt: 'p', aspect_ratio: '3:4' }, '목록이 없으면 비율만 보냄');
});

test('generate: 키를 Authorization 헤더로만 보내고 이미지·실제 비용을 돌려준다', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonRes(200, { created: 1, data: [{ b64_json: PNG_1PX, media_type: 'image/png' }], usage: { cost: 0.009 } });
  };
  const a = createOpenRouterAdapter({ getKey: () => 'sk-or-secret', fetchImpl });
  const out = await a.generate({ model: 'black-forest-labs/flux-3-image-klein', prompt: 'hi', aspect: '1:1' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${OR_BASE}/images`);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-or-secret');
  assert.ok(!calls[0].url.includes('sk-or-secret'));
  assert.ok(!calls[0].init.body.includes('sk-or-secret'));
  assert.equal(out.costUsd, 0.009);
  assert.equal(out.costIsEstimate, false);
  assert.equal(out.blob.type, 'image/png');
  assert.ok(out.blob.size > 0);
});

test('generate: 결과가 주소로 오면 키 없이 받는다', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, auth: init?.headers?.Authorization });
    if (url.endsWith('/images')) return jsonRes(200, { data: [{ url: 'https://cdn.example/x.png', media_type: 'image/png' }], usage: {} });
    return new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), { status: 200 });
  };
  const out = await createOpenRouterAdapter({ getKey: () => 'k', fetchImpl }).generate({ model: 'm', prompt: 'p', aspect: '1:1' });
  assert.equal(seen[1].auth, undefined);
  assert.equal(out.costIsEstimate, true);
});

test('generate: 키가 없으면 요청을 보내지 않는다', async () => {
  let called = false;
  const a = createOpenRouterAdapter({ getKey: () => null, fetchImpl: async () => { called = true; } });
  await assert.rejects(a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), (e) => e.code === 'no-key');
  assert.equal(called, false);
});

test('toEngineError: 상태 코드별 쉬운 말과 재시도 여부', () => {
  assert.equal(toEngineError(401).retryable, false);
  assert.match(toEngineError(401).message, /키가 잘못/);
  assert.equal(toEngineError(429, '', '3').retryable, true);
  assert.equal(toEngineError(429, '', '3').retryAfterMs, 3000);
  assert.equal(toEngineError(502).retryable, true);
  assert.match(toEngineError(403, JSON.stringify({ error: { message: 'x', metadata: { limit_source: 'openrouter_key_limit' } } })).message, /키의 사용 한도/);
  assert.equal(toEngineError(402, JSON.stringify({ error: { metadata: { limit_source: 'openrouter_in_flight_budget' } } })).retryable, true);
  assert.equal(toEngineError(402).retryable, false);
});

test('generate: HTTP 오류를 EngineError로 바꾼다', async () => {
  const a = createOpenRouterAdapter({ getKey: () => 'k', fetchImpl: async () => jsonRes(400, { error: { message: 'bad aspect' } }) });
  await assert.rejects(a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), (e) => e.status === 400 && /bad aspect/.test(e.message));
});

test('catalog: 목록을 줄이고 :free 모델 중 가격이 0인 것만 무료로 분류', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/images/models')) {
      return jsonRes(200, { data: [
        { id: 'a/paid', name: 'Paid', supported_parameters: { aspect_ratio: { type: 'enum', values: ['1:1', 'auto'] }, n: { type: 'range' } } },
        { id: 'r/free:free', name: 'Free', supported_parameters: {} },
        { id: 'x/notfree:free', name: 'Nope', supported_parameters: {} },
      ] });
    }
    if (url.includes('r/free:free')) return jsonRes(200, { endpoints: [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0 }] }] });
    return jsonRes(200, { endpoints: [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01 }] }] });
  };
  const c = await fetchCatalog(fetchImpl);
  assert.deepEqual(c.models[0], { id: 'a/paid', name: 'Paid', params: ['aspect_ratio', 'n'], aspects: ['1:1'] });
  assert.deepEqual(c.free, ['r/free:free']);
  assert.equal(compactCatalog({}).length, 0);
});

test('pricing: 장당 가격 추정', () => {
  assert.equal(perImagePrice([{ billable: 'output_image', unit: 'image', cost_usd: 0.008, variant: '768' }, { billable: 'output_image', unit: 'image', cost_usd: 0.009, variant: '1k' }]), 0.009);
  assert.equal(perImagePrice([{ billable: 'output_image', unit: 'megapixel', cost_usd: 0.014 }]), 0.014);
  assert.equal(perImagePrice([{ billable: 'output_image', unit: 'token', cost_usd: 0.00003 }]), null);
  assert.equal(isPricingFree([{ cost_usd: 0 }]), true);
  assert.equal(isPricingFree([]), false);
});

test('generate: 생성은 됐는데 이미지를 못 받으면 재시도 없이 비용을 알려 준다(중복 과금 방지)', async () => {
  let posts = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/images')) { posts++; return jsonRes(200, { data: [{ url: 'https://cdn.example/x.png' }], usage: { cost: 0.04 } }); }
    return new Response('nope', { status: 403 });
  };
  const a = createOpenRouterAdapter({ getKey: () => 'k', fetchImpl });
  await assert.rejects(
    withRetry(() => a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), { sleep: async () => {} }),
    (e) => e.code === 'download-failed' && e.charged === true && e.chargedUsd === 0.04 && e.retryable === false,
  );
  assert.equal(posts, 1);
});

test('generate: 응답 본문이 깨져도 쉬운 말 오류로 바꾼다', async () => {
  const a = createOpenRouterAdapter({ getKey: () => 'k', fetchImpl: async () => new Response('{not json', { status: 200 }) });
  await assert.rejects(a.generate({ model: 'm', prompt: 'p', aspect: '1:1' }), (e) => e.name === 'EngineError' && e.charged && /받아 오지 못했습니다/.test(e.message));
});

test('catalog: 가격을 확인하지 못한 :free 모델은 무료로 보지 않는다', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/images/models')) return jsonRes(200, { data: [{ id: 'r/x:free', name: 'X', supported_parameters: {} }] });
    return jsonRes(500, {});
  };
  assert.deepEqual((await fetchCatalog(fetchImpl)).free, []);
});
