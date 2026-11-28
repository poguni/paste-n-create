import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseList, parseCsv, parseCsvRows, buildPlan, planPicks, resolveEngine, slugName, MAX_ITEMS } from '../js/batch.js';
import { createRunner } from '../js/runner.js';
import { createLimiter, EngineError } from '../js/queue.js';
import { DEFAULT_PRESETS, normalizePresetList, newPresetId, findPreset } from '../js/presets.js';
import { normalizeSettings } from '../js/settings.js';
import { estimatePicks, reservedOf } from '../js/cost.js';
import {
  buildBatchBody, normalizeBatchState, findInlinedResponses, matchBatchResults, createGeminiBatchClient,
} from '../js/engines/gemini-batch.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const imgResp = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1PX } }] } }] };

// ───────── 입력 해석 ─────────

test('목록: 줄마다 하나, "이름 | 설명"은 나누고 빈 줄·# 줄은 건너뛴다', () => {
  const { items, errors } = parseList('잠자리\n\n# 메모\n나비 | 날개를 편 호랑나비\n | \n');
  assert.deepEqual(items.map((i) => [i.name, i.prompt]), [['잠자리', '잠자리'], ['나비', '날개를 편 호랑나비']]);
  assert.equal(errors.length, 1);
  assert.equal(slugName('a/b: c?'), 'a_b_c');
  assert.equal(parseList(Array.from({ length: MAX_ITEMS + 3 }, (_, i) => `x${i}`).join('\n')).items.length, MAX_ITEMS);
});

test('CSV: 따옴표·쉼표·줄바꿈, 탭 구분(스프레드시트 붙여 넣기)도 읽는다', () => {
  assert.deepEqual(parseCsvRows('a,b\n"x, y","he said ""hi""\nok"\n'), [['a', 'b'], ['x, y', 'he said "hi"\nok']]);
  assert.deepEqual(parseCsvRows('name\tprompt\n잠자리\t푸른 잠자리'), [['name', 'prompt'], ['잠자리', '푸른 잠자리']]);
  const { items, errors } = parseCsv('﻿name,prompt,preset,engine,aspect,remove_bg,memo\ndragonfly,푸른 잠자리,세밀화(도감),cloudflare,3:4,yes,x\n,빈 이름,,,,no,\nbad,,,,,,\nweird,w,,,2:1,,');
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], { name: 'dragonfly', prompt: '푸른 잠자리', preset: '세밀화(도감)', engine: 'cloudflare', aspect: '3:4', removeBg: 'yes', line: 2 });
  assert.equal(items[1].name, '빈_이름');
  assert.equal(items[2].aspect, '', '지원하지 않는 비율은 비움');
  assert.ok(errors.some((e) => /memo/.test(e)));
  assert.ok(errors.some((e) => /prompt가 비어/.test(e)));
  assert.ok(errors.some((e) => /2:1/.test(e)));
  assert.match(parseCsv('a,b\n1,2').errors[0], /열 이름/);
});

const OPTIONS = [
  { key: 'cloudflare:@cf/x/schnell', engine: 'cloudflare', model: '@cf/x/schnell', label: 'FLUX.1 schnell', neuronsPerImage: 58 },
  { key: 'gemini-batch:g', engine: 'gemini-batch', model: 'g', label: 'Gemini 배치', unitCostUsd: 0.0195 },
  { key: 'openrouter:off', engine: 'openrouter', model: 'off', label: 'Off', disabled: true, note: '사용 안 함' },
];

test('계획: 항목 × 엔진 × 장 수, CSV 칸이 화면 선택보다 우선한다', () => {
  const items = parseCsv('name,prompt,preset,engine,aspect\na,사과,,,\nb,배,사진(실사),gemini-batch,\nc,감,-,,9:16\nd,귤,,없는엔진,\ne,밤,,openrouter,').items;
  const picks = [{ ...OPTIONS[0], count: 2 }];
  const preset = findPreset('app-icon');
  const { plan, warnings } = buildPlan({ items, picks, options: OPTIONS, presets: DEFAULT_PRESETS, preset, aspect: '1:1', counts: {} });
  assert.deepEqual(plan.map((p) => [p.name, p.opt.engine, p.count, p.aspect, p.presetId]), [
    ['a', 'cloudflare', 2, '1:1', 'app-icon'],
    ['b', 'gemini-batch', 1, '4:3', 'photo'],
    ['c', 'cloudflare', 2, '9:16', 'raw'],
  ]);
  assert.match(plan[0].finalPrompt, /^App icon of 사과/);
  assert.equal(plan[2].finalPrompt, '감', "'-'이면 템플릿 없이 그대로");
  assert.equal(warnings.length, 2);
  const pp = planPicks(plan);
  assert.equal(pp.find((p) => p.engine === 'cloudflare').count, 4);
  const est = estimatePicks(pp);
  assert.equal(est.cfNeurons, 232);
  assert.equal(est.byEngine.gemini, 0.0195, 'Gemini 배치는 Gemini 예산');
  assert.equal(resolveEngine('FLUX.1 schnell', OPTIONS).key, OPTIONS[0].key);
  assert.equal(reservedOf([{ status: 'running', engine: 'gemini-batch', unitCostUsd: 0.0195 }]).byEngine.gemini, 0.0195);
});

// ───────── 프리셋 ─────────

test('프리셋: 저장 목록을 바로잡고, 비면 기본 22종을 쓴다', () => {
  assert.equal(DEFAULT_PRESETS.length, 22);
  assert.equal(normalizeSettings({ presets: [] }).presets, null);
  const list = normalizePresetList([
    { id: 'user-1', name: '내 프리셋', template: 'Icon of {subject}', aspect: '2:1', removeBg: 'maybe', swatch: ['red', '#fff'] },
    { id: 'user-1', name: '중복', template: 'x' },
    { id: 'x', name: '', template: 'y' },
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id: 'user-1', name: '내 프리셋', summary: '', aspect: '1:1', removeBg: 'no', swatch: ['#D5D8DE', '#8A909C'], template: 'Icon of {subject}' });
  assert.equal(newPresetId(list), 'user-2');
  assert.equal(findPreset('nope', list).id, 'user-1');
});

// ───────── 실행기(가짜 어댑터) ─────────

function makeWorld({ generate, limits = { cf: 3, gm: 2 } } = {}) {
  const results = new Map();
  const paused = new Set();
  const limiter = createLimiter((k) => limits[k] || 1);
  const runner = createRunner({
    limiter,
    limiterKey: (e) => (e === 'cloudflare' ? 'cf' : 'gm'),
    adapterFor: () => ({ generate }),
    getResult: (id) => results.get(id),
    isPaused: (j) => paused.has(j),
    retry: { delays: [1, 1, 1], sleep: async () => {} },
  });
  const add = (id, engine = 'cloudflare', jobId = 'job1') => results.set(id, { id, engine, jobId, status: 'queued', model: 'm', finalPrompt: 'p', aspect: '1:1' });
  const runOne = (id) => runner.run(id, { onStart: () => { results.get(id).status = 'running'; } }).then((o) => {
    const r = results.get(id);
    if (r && o.kind !== 'skipped') r.status = o.kind === 'done' ? 'done' : 'failed';
    return o;
  });
  return { results, paused, runner, add, runOne };
}

test('실행기: 80건을 엔진별 동시 처리 수를 지켜 모두 끝낸다', async () => {
  let active = 0;
  let peak = 0;
  const w = makeWorld({ generate: async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 2)); active--; return { ok: 1 }; } });
  for (let i = 0; i < 80; i++) w.add(`r${i}`);
  const outs = await Promise.all([...w.results.keys()].map(w.runOne));
  assert.equal(outs.filter((o) => o.kind === 'done').length, 80);
  assert.equal(peak, 3, 'Cloudflare 동시 3개');
});

test('실행기: 429는 다시 시도하고, 인증 오류는 바로 실패한다', async () => {
  const calls = new Map();
  const w = makeWorld({
    generate: async (job, signal) => {
      const n = (calls.get('x') || 0) + 1;
      calls.set('x', n);
      if (n <= 2) throw new EngineError('너무 많음', { status: 429, retryable: true });
      return { ok: 1 };
    },
  });
  w.add('a');
  const retries = [];
  const o = await w.runner.run('a', { onRetry: (n) => retries.push(n) });
  assert.equal(o.kind, 'done');
  assert.deepEqual(retries, [1, 2]);
  const w2 = makeWorld({ generate: async () => { throw new EngineError('키 오류', { status: 401, code: 'bad-key' }); } });
  w2.add('b');
  let tries = 0;
  const o2 = await w2.runner.run('b', { onStart: () => { tries++; } });
  assert.equal(o2.kind, 'failed');
  assert.equal(o2.err.code, 'bad-key');
  assert.equal(tries, 1);
});

test('실행기: 대기 중 취소한 작업은 요청을 보내지 않는다', async () => {
  let sent = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = makeWorld({ generate: async () => { sent++; await gate; return { ok: 1 }; }, limits: { cf: 1 } });
  w.add('a'); w.add('b'); w.add('c');
  const ps = ['a', 'b', 'c'].map(w.runOne);
  await new Promise((r) => setTimeout(r, 5));
  // b는 아직 차례를 기다리는 중: 취소 표시 후 중단
  w.results.get('b').status = 'failed';
  w.runner.cancel('b');
  release();
  const outs = await Promise.all(ps);
  assert.equal(outs[1].kind, 'skipped');
  assert.equal(sent, 2);
});

test('실행기: 일시 정지하면 새 요청을 시작하지 않고, 재개하면 이어서 한다', async () => {
  let sent = 0;
  const w = makeWorld({ generate: async () => { sent++; return { ok: 1 }; }, limits: { cf: 1 } });
  w.paused.add('job1');
  for (let i = 0; i < 5; i++) w.add(`r${i}`);
  w.add('other', 'cloudflare', 'job2'); // 다른 작업은 막지 않음
  const ps = [...w.results.keys()].map(w.runOne);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent, 1, '정지한 작업은 시작하지 않고, 다른 작업(job2)만 실행');
  w.paused.delete('job1');
  w.runner.wake();
  const outs = await Promise.all(ps);
  assert.equal(outs.filter((o) => o.kind === 'done').length, 6);
});

test('실행기: 무료 모델 간격(분당 20회)을 지킨다', async () => {
  const starts = [];
  const limiter = createLimiter(() => 4);
  const results = new Map([['a', { id: 'a', engine: 'openrouter-free', status: 'queued' }], ['b', { id: 'b', engine: 'openrouter-free', status: 'queued' }]]);
  const runner = createRunner({
    limiter, limiterKey: () => 'or', getResult: (id) => results.get(id),
    adapterFor: () => ({ generate: async () => { starts.push(Date.now()); return {}; } }),
    minIntervalMs: (e) => (e === 'openrouter-free' ? 30 : 0),
  });
  await Promise.all(['a', 'b'].map((id) => runner.run(id)));
  assert.ok(starts[1] - starts[0] >= 25, `간격 ${starts[1] - starts[0]}ms`);
});

// ───────── Gemini 배치 ─────────

test('배치: 제출 본문과 키 헤더, 작업 이름', async () => {
  const body = buildBatchBody('gemini-2.5-flash-image', [{ key: 'r1', prompt: 'p', aspect: '3:4' }]);
  const req = body.batch.input_config.requests.requests[0];
  assert.equal(req.metadata.key, 'r1');
  assert.deepEqual(req.request.generationConfig.imageConfig, { aspectRatio: '3:4' });
  const calls = [];
  const c = createGeminiBatchClient({ getKey: () => 'AIza-secret', fetchImpl: async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ name: 'batches/abc', metadata: {} })); } });
  assert.deepEqual(await c.submit('gemini-2.5-flash-image', [{ key: 'r1', prompt: 'p', aspect: '1:1' }]), { name: 'batches/abc' });
  assert.match(calls[0].url, /models\/gemini-2\.5-flash-image:batchGenerateContent$/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIza-secret');
  assert.ok(!calls[0].url.includes('AIza'));
});

test('배치: 상태·결과 위치가 문서마다 달라도 읽는다', () => {
  assert.equal(normalizeBatchState({ metadata: { state: 'BATCH_STATE_RUNNING' } }), 'running');
  assert.equal(normalizeBatchState({ state: 'JOB_STATE_SUCCEEDED' }), 'succeeded');
  assert.equal(normalizeBatchState({ metadata: { state: 'JOB_STATE_EXPIRED' } }), 'expired');
  assert.equal(normalizeBatchState({ done: true }), 'succeeded');
  const items = [{ response: imgResp, metadata: { key: 'r1' } }];
  for (const shape of [
    { response: { inlinedResponses: { inlinedResponses: items } } },
    { response: { inlinedResponses: items } },
    { response: { output: { inlinedResponses: { inlinedResponses: items } } } },
    { dest: { inlinedResponses: items } },
  ]) assert.equal(findInlinedResponses(shape)?.length, 1);
  const m = matchBatchResults([{ response: imgResp }, { error: { message: 'bad' } }, { response: { promptFeedback: { blockReason: 'SAFETY' } } }], ['r1', 'r2', 'r3']);
  assert.equal(m.get('r1').blob.type, 'image/png');
  assert.match(m.get('r2').error, /bad/);
  assert.match(m.get('r3').error, /안전 기준/);
});

test('배치: 끝나면 결과를 key에 맞춰 돌려주고, 실패·만료도 알려 준다', async () => {
  const states = [
    { metadata: { state: 'JOB_STATE_PENDING' } },
    { metadata: { state: 'JOB_STATE_SUCCEEDED' }, response: { inlinedResponses: { inlinedResponses: [{ response: imgResp, metadata: { key: 'r2' } }, { response: imgResp, metadata: { key: 'r1' } }] } } },
    { metadata: { state: 'JOB_STATE_SUCCEEDED' }, response: { responsesFile: 'files/x' } },
  ];
  let i = 0;
  const c = createGeminiBatchClient({ getKey: () => 'k', fetchImpl: async () => new Response(JSON.stringify(states[i++])) });
  assert.deepEqual(await c.status('batches/a', ['r1', 'r2']), { state: 'pending', results: null, error: '' });
  const done = await c.status('batches/a', ['r1', 'r2']);
  assert.equal(done.state, 'succeeded');
  assert.ok(done.results.get('r1').blob && done.results.get('r2').blob);
  const odd = await c.status('batches/a', ['r1']);
  assert.equal(odd.state, 'failed');
  await assert.rejects(createGeminiBatchClient({ getKey: () => null }).status('batches/a'), (e) => e.code === 'no-key');
});

// ───────── 검토 반영 ─────────

test('실행기: 요청 간격을 기다리는 사이 일시 정지하면 시작하지 않는다', async () => {
  let sent = 0;
  const paused = new Set();
  const results = new Map([['a', { id: 'a', engine: 'openrouter-free', jobId: 'j', status: 'queued' }], ['b', { id: 'b', engine: 'openrouter-free', jobId: 'j', status: 'queued' }]]);
  const runner = createRunner({
    limiter: createLimiter(() => 1), limiterKey: () => 'or', getResult: (id) => results.get(id), isPaused: (j) => paused.has(j),
    adapterFor: () => ({ generate: async () => { sent++; return {}; } }), minIntervalMs: () => 40,
  });
  const pa = runner.run('a');
  const pb = runner.run('b');
  await pa;
  paused.add('j'); // b는 40ms 간격을 기다리는 중
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sent, 1, '정지 중에는 b를 보내지 않음');
  paused.delete('j');
  runner.wake();
  assert.equal((await pb).kind, 'done');
  assert.equal(sent, 2);
});

test('실행기: 재시도 대기 중 일시 정지하면 다음 요청은 재개 뒤에 보낸다', async () => {
  let calls = 0;
  const paused = new Set();
  const results = new Map([['a', { id: 'a', engine: 'cloudflare', jobId: 'j', status: 'queued' }]]);
  const runner = createRunner({
    limiter: createLimiter(() => 1), limiterKey: () => 'cf', getResult: (id) => results.get(id), isPaused: (j) => paused.has(j),
    adapterFor: () => ({ generate: async () => { calls++; if (calls === 1) { paused.add('j'); throw new EngineError('바쁨', { status: 503, retryable: true }); } return {}; } }),
    retry: { delays: [1], sleep: async () => {} },
  });
  const p = runner.run('a');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 1);
  paused.delete('j');
  runner.wake();
  assert.equal((await p).kind, 'done');
  assert.equal(calls, 2);
});

test('배치: 지운 항목 자리는 비워 두고 제출 순서로 맞춘다(key 없는 결과)', () => {
  const keysAt = [];
  keysAt[0] = 'r0';
  keysAt[2] = 'r2'; // r1은 지움
  const m = matchBatchResults([{ response: imgResp }, { error: { message: 'x' } }, { response: imgResp }], keysAt);
  assert.ok(m.get('r0').blob && m.get('r2').blob);
  assert.equal(m.size, 2);
});

test('배치: 서버에 없는 배치(404)는 missing, 취소된 배치도 끝난 결과는 읽는다', async () => {
  const responses = [
    new Response('{"error":{"message":"not found"}}', { status: 404 }),
    new Response(JSON.stringify({ metadata: { state: 'JOB_STATE_CANCELLED' }, response: { inlinedResponses: { inlinedResponses: [{ response: imgResp, metadata: { key: 'r1' } }] } } })),
    new Response(JSON.stringify({ metadata: { state: 'JOB_STATE_CANCELLED' } })),
    new Response(JSON.stringify({ metadata: { state: 'JOB_STATE_SUCCEEDED' } })),
  ];
  const c = createGeminiBatchClient({ getKey: () => 'k', fetchImpl: async () => responses.shift() });
  assert.equal((await c.status('batches/x', [])).state, 'missing');
  const cancelled = await c.status('batches/x', ['r1', 'r2']);
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.results.get('r1').blob);
  assert.equal(cancelled.results.has('r2'), false);
  assert.equal((await c.status('batches/x', [])).results, null);
  const lost = await c.status('batches/x', []);
  assert.equal(lost.state, 'failed');
  assert.equal(lost.resultsMissing, true, '끝났는데 결과가 없으면 청구됐을 수 있음');
});
