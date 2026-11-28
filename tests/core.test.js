import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as keys from '../js/keys.js';
import { normalizeWorkerUrl, normalizeSettings, defaultSettings } from '../js/settings.js';
import { addUsage, emptyUsage, estimatePicks, checkBudget, reservedOf, monthSpend, orFreeToday, fmtUsd } from '../js/cost.js';
import { withRetry, createLimiter, EngineError } from '../js/queue.js';
import { composePrompt, DEFAULT_PRESETS } from '../js/presets.js';

test('keys: 메모리에만 두고 마스킹·지우기가 동작한다', () => {
  keys.clearAllKeys();
  let changes = 0;
  const off = keys.onKeysChange(() => changes++);
  keys.setKey('openrouter', '  sk-or-v1-abcdef1234567f3a  ');
  assert.equal(keys.getKey('openrouter'), 'sk-or-v1-abcdef1234567f3a');
  assert.equal(keys.maskKey('openrouter'), 'sk-or-…f3a');
  assert.equal(keys.keyCount(), 1);
  keys.setKey('openrouter', '   ');
  assert.equal(keys.getKey('openrouter'), null);
  keys.setKey('gemini', 'AIzaXYZ1234567890');
  keys.clearKey('gemini');
  assert.equal(keys.hasKey('gemini'), false);
  assert.throws(() => keys.setKey('unknown', 'x'));
  off();
  assert.equal(changes, 4);
});

test('settings: 키 필드가 없고, 잘못된 값은 기본값으로 바로잡는다', () => {
  const s = normalizeSettings({ theme: 'neon', defaults: { count: 9, aspect: '2:1' }, budget: { openrouterMonthlyUsd: -1 } });
  assert.equal(s.theme, 'clean');
  assert.equal(s.defaults.count, 4);
  assert.equal(s.defaults.aspect, '1:1');
  assert.equal(s.budget.openrouterMonthlyUsd, 3);
  assert.equal(s.engines.openrouter.models.length, 3);
  assert.ok(!JSON.stringify(defaultSettings()).toLowerCase().includes('apikey'));
});

test('settings: 저장된 모델 목록은 통째로 바뀌고 빈 ID는 버린다', () => {
  const s = normalizeSettings({ engines: { openrouter: { models: [{ id: ' a/b ', label: '', slot: 'x', unitCostUsd: '0.02' }, { id: '' }] } } });
  assert.deepEqual(s.engines.openrouter.models, [{ id: 'a/b', label: 'a/b', slot: 'balanced', unitCostUsd: 0.02, costIsEstimate: false, enabled: true }]);
  assert.equal(s.engines.cloudflare.models.length, 2, '다른 엔진 기본값은 유지');
});

test('cost: 사용량을 달·날짜별로 더하고 예산을 넘으면 막는다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  let u = emptyUsage();
  u = addUsage(u, { engine: 'openrouter', usd: 2.95 }, d);
  u = addUsage(u, { engine: 'openrouter-free', free: true }, d);
  assert.equal(monthSpend(u, 'openrouter', d), 2.95);
  assert.equal(orFreeToday(u, d), 1);

  const settings = normalizeSettings({});
  const est = estimatePicks([{ engine: 'openrouter', unitCostUsd: 0.05, count: 2, costIsEstimate: true }, { engine: 'openrouter-free', count: 1 }]);
  assert.deepEqual(est, { usd: 0.1, byEngine: { openrouter: 0.1, gemini: 0 }, paidByEngine: { openrouter: 2, gemini: 0 }, orFree: 1, cfNeurons: 0, images: 3, paidImages: 2, hasEstimate: true });
  const over = checkBudget({ usage: u, settings, estimate: est, d });
  assert.equal(over.ok, false);
  assert.match(over.reason, /한도/);
  assert.equal(checkBudget({ usage: u, settings, estimate: { usd: 0.1, orFree: 0 }, d: new Date('2026-12-01T03:00:00Z') }).ok, true);
});

test('cost: 무료 모델 하루 50회를 넘으면 막는다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  const u = { ...emptyUsage(), orFree: { '2026-11-27': 49 } };
  assert.equal(checkBudget({ usage: u, settings: normalizeSettings({}), estimate: { usd: 0, orFree: 2 }, d }).ok, false);
  assert.equal(fmtUsd(0.009), '0.009');
  assert.equal(fmtUsd(1.4), '1.40');
});

test('queue: 재시도할 수 있는 오류만 2→4→8초 간격으로 최대 3번 다시 한다', async () => {
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); };
  let calls = 0;
  const out = await withRetry(async () => {
    calls++;
    if (calls < 3) throw new EngineError('429', { retryable: true });
    return 'ok';
  }, { sleep });
  assert.equal(out, 'ok');
  assert.deepEqual(slept, [2000, 4000]);

  slept.length = 0;
  await assert.rejects(withRetry(async () => { throw new EngineError('x', { retryable: true }); }, { sleep }));
  assert.deepEqual(slept, [2000, 4000, 8000]);

  slept.length = 0;
  await assert.rejects(withRetry(async () => { throw new EngineError('401', { status: 401 }); }, { sleep }));
  assert.deepEqual(slept, [], '인증 오류는 재시도하지 않음');
});

test('queue: Retry-After가 더 길면 그만큼 기다린다', async () => {
  const slept = [];
  let n = 0;
  await withRetry(async () => { if (n++ === 0) throw new EngineError('429', { retryable: true, retryAfterMs: 5000 }); return 1; },
    { sleep: async (ms) => slept.push(ms) });
  assert.deepEqual(slept, [5000]);
});

test('queue: 엔진별 동시 실행 수를 지킨다', async () => {
  const run = createLimiter((k) => (k === 'a' ? 2 : 1));
  let active = 0;
  let peak = 0;
  const task = () => new Promise((r) => { active++; peak = Math.max(peak, active); setTimeout(() => { active--; r(); }, 10); });
  await Promise.all(Array.from({ length: 6 }, () => run('a', task)));
  assert.equal(peak, 2);
});

test('presets: 22종이고 {subject}를 채운다', () => {
  assert.equal(DEFAULT_PRESETS.length, 22);
  assert.equal(new Set(DEFAULT_PRESETS.map((p) => p.id)).size, 22);
  const p = DEFAULT_PRESETS[0];
  assert.match(composePrompt(p, ' 웃는 물방울 '), /^App icon of 웃는 물방울\./);
  assert.equal(composePrompt(p, '  '), '');
});

test('cost: 진행 중인 요청의 예상분까지 세어 연달아 눌러도 한도를 넘지 않는다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  const usage = addUsage(emptyUsage(), { engine: 'openrouter', usd: 2.92 }, d);
  const settings = normalizeSettings({});
  const one = estimatePicks([{ engine: 'openrouter', unitCostUsd: 0.05, count: 1 }]);
  assert.equal(checkBudget({ usage, settings, estimate: one, d }).ok, true);
  const reserved = reservedOf([{ status: 'running', engine: 'openrouter', unitCostUsd: 0.05 }, { status: 'done', engine: 'openrouter', unitCostUsd: 9 }]);
  assert.deepEqual(reserved, { usd: 0.05, byEngine: { openrouter: 0.05, gemini: 0 }, orFree: 0, cfNeurons: 0 });
  assert.equal(checkBudget({ usage, settings, estimate: one, reserved, d }).ok, false);
  const freeRes = reservedOf([{ status: 'queued', engine: 'openrouter-free' }]);
  const u2 = { ...emptyUsage(), orFree: { '2026-11-27': 49 } };
  assert.equal(checkBudget({ usage: u2, settings, estimate: { usd: 0, orFree: 1, paidImages: 0 }, reserved: freeRes, d }).ok, false);
});

test('cost: 예상 비용 0인 유료 모델도 이미 한도에 닿았으면 막는다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  const usage = addUsage(emptyUsage(), { engine: 'openrouter', usd: 3 }, d);
  const zero = estimatePicks([{ engine: 'openrouter', unitCostUsd: 0, count: 1 }]);
  assert.equal(checkBudget({ usage, settings: normalizeSettings({}), estimate: zero, d }).ok, false);
  const freeOnly = estimatePicks([{ engine: 'openrouter-free', count: 1 }]);
  assert.equal(checkBudget({ usage, settings: normalizeSettings({}), estimate: freeOnly, d }).ok, true, '무료만 고르면 유료 한도와 상관없음');
});

test('queue: 생성 뒤 실패(charged)는 재시도하지 않는다', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new EngineError('받기 실패', { charged: true, code: 'download-failed' }); }, { sleep: async () => {} }));
  assert.equal(calls, 1);
});

test('cost: Gemini는 OpenRouter와 따로 월 한도를 센다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  const settings = normalizeSettings({ budget: { openrouterMonthlyUsd: 3, geminiMonthlyUsd: 1 } });
  const usage = addUsage(emptyUsage(), { engine: 'gemini', usd: 0.98 }, d);
  const gm = estimatePicks([{ engine: 'gemini', unitCostUsd: 0.039, count: 1 }]);
  assert.equal(gm.byEngine.gemini, 0.039);
  const over = checkBudget({ usage, settings, estimate: gm, d });
  assert.equal(over.ok, false);
  assert.match(over.reason, /Gemini 앱 한도/);
  const orOnly = estimatePicks([{ engine: 'openrouter', unitCostUsd: 0.05, count: 1 }]);
  assert.equal(checkBudget({ usage, settings, estimate: orOnly, d }).ok, true, 'Gemini를 많이 써도 OpenRouter는 막지 않음');
  const reserved = reservedOf([{ status: 'running', engine: 'gemini', unitCostUsd: 0.039 }]);
  assert.equal(reserved.byEngine.gemini, 0.039);
  const small = estimatePicks([{ engine: 'gemini', unitCostUsd: 0.001, count: 1 }]);
  assert.equal(checkBudget({ usage, settings, estimate: small, d }).ok, true);
  assert.equal(checkBudget({ usage, settings, estimate: small, reserved, d }).ok, false, '진행 중인 Gemini 요청도 센다');
});

test('cost: Cloudflare 뉴런은 금액 0, 하루 10,000뉴런을 넘으면 막는다', () => {
  const d = new Date('2026-11-27T03:00:00Z');
  const settings = normalizeSettings({});
  const est = estimatePicks([{ engine: 'cloudflare', neuronsPerImage: 58, count: 4 }]);
  assert.equal(est.usd, 0);
  assert.equal(est.paidImages, 0);
  assert.equal(est.cfNeurons, 232);
  let u = addUsage(emptyUsage(), { engine: 'cloudflare', neurons: 9800 }, d);
  assert.equal(checkBudget({ usage: u, settings, estimate: est, d }).ok, false);
  assert.match(checkBudget({ usage: u, settings, estimate: est, d }).reason, /Cloudflare 오늘 무료 한도/);
  u = addUsage(emptyUsage(), { engine: 'cloudflare', neurons: 9700 }, d);
  assert.equal(checkBudget({ usage: u, settings, estimate: est, d }).ok, true);
  const reserved = reservedOf([{ status: 'queued', engine: 'cloudflare', neuronsPerImage: 104 }]);
  assert.equal(reserved.cfNeurons, 104);
  assert.equal(checkBudget({ usage: u, settings, estimate: est, reserved, d }).ok, false, '진행 중 뉴런도 센다');
  assert.equal(checkBudget({ usage: u, settings, estimate: est, d: new Date('2026-11-28T03:00:00Z') }).ok, true, 'UTC 날짜가 바뀌면 초기화');
});

test('settings: Gemini·Cloudflare 모델과 Worker 주소를 바로잡는다', () => {
  const s = normalizeSettings({ engines: {
    gemini: { models: [{ id: 'models/gemini-x', unitCostUsd: '-1' }, { id: '' }] },
    cloudflare: { workerUrl: 'http://evil.example', models: [{ id: '@cf/black-forest-labs/flux-1-schnell', neuronsPerImage: '58.4' }] },
  } });
  assert.deepEqual(s.engines.gemini.models, [{ id: 'gemini-x', label: 'models/gemini-x', unitCostUsd: 0, enabled: true }]);
  assert.equal(s.engines.cloudflare.workerUrl, '', 'https가 아니면 버림');
  assert.deepEqual(s.engines.cloudflare.models[0], { id: '@cf/black-forest-labs/flux-1-schnell', label: '@cf/black-forest-labs/flux-1-schnell', neuronsPerImage: 58, squareOnly: true, enabled: true });
  assert.equal(normalizeWorkerUrl('https://a.b.workers.dev/'), 'https://a.b.workers.dev');
  assert.equal(normalizeWorkerUrl('https://a.b.workers.dev/?t=secret'), '', '주소에 토큰을 넣지 못하게');
  assert.equal(normalizeWorkerUrl('https://u:p@a.b.workers.dev'), '');
  assert.equal(normalizeWorkerUrl('http://localhost:8787'), 'http://localhost:8787');
});

test('cost: 사용량에 이미 기록한(settled) 결과는 예약분에서 뺀다', () => {
  const r = reservedOf([{ status: 'running', engine: 'gemini', unitCostUsd: 0.039, settled: true }, { status: 'running', engine: 'gemini', unitCostUsd: 0.039 }]);
  assert.equal(r.byEngine.gemini, 0.039);
});
