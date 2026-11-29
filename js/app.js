// 앱 진입점: 상태, 동작, 화면 갱신을 묶습니다.

import * as keys from './keys.js';
import { KEY_LABELS } from './keys.js';
import { applyTheme, loadTheme } from './theme.js';
import { loadSettings, saveSettings, loadUsage, saveUsage, loadCatalog, saveCatalog, catalogFresh, db } from './store.js';
import {
  addUsage, estimatePicks, checkBudget, reservedOf, orFreeToday, cfNeuronsToday, fmtUsd, isFreeEngine, capacityLines,
  OR_FREE_DAILY_LIMIT, CF_DAILY_NEURONS,
} from './cost.js';
import { createLimiter } from './queue.js';
import { createRunner } from './runner.js';
import { parseList, parseCsv, buildPlan, planPicks } from './batch.js';
import { createOpenRouterAdapter, fetchCatalog } from './engines/openrouter.js';
import { createGeminiAdapter } from './engines/gemini.js';
import { createGeminiBatchClient, BATCH_PRICE_FACTOR, MAX_BATCH_REQUESTS } from './engines/gemini-batch.js';
import { createCloudflareAdapter } from './engines/cloudflare.js';
import { DEFAULT_PRESETS, composePrompt, findPreset, newPresetId, normalizePreset } from './presets.js';
import { renderHeader } from './ui/header.js';
import { renderPresets } from './ui/presets.js';
import { mountPrompt } from './ui/prompt.js';
import { mountResults } from './ui/results.js';
import { renderInspector } from './ui/inspector.js';
import { renderPage } from './ui/pages.js';
import { openKeyDialog } from './ui/key-dialog.js';
import { openPresetDialog } from './ui/preset-dialog.js';
import { keepFocus } from './dom.js';
import { openLightbox } from './ui/lightbox.js';
import { toast } from './ui/toast.js';
import { removeBackground, progressText } from './bgremove.js';
import { normalizeRecipe, extOf, renderCanvas, canvasToBlob } from './imageops.js';
import { clearPreviewCache } from './ui/inspector.js';
import { renderName, QUICK_RULE } from './naming.js';
import {
  buildExportFiles, zipBlob, downloadBlob, canPickFolder, savedFolder, pickFolder, forgetFolder, ensureWritable, existingNames, writeFiles, makeFaviconFiles,
  hasPermission, ensurePermission,
} from './export.js';
import { FLOW_URL, importMime, baseName, MAX_IMPORT_BYTES, watchFolder } from './flow.js';

// ───────── 상태 ─────────
const settings0 = loadSettings();
settings0.theme = applyTheme(loadTheme());
const presets0 = settings0.presets || DEFAULT_PRESETS;

const state = {
  view: 'work',
  settings: settings0,
  usage: loadUsage(),
  catalog: loadCatalog(),
  catalogLoading: false,
  catalogError: '',
  presets: presets0,
  presetId: presets0[0].id,
  presetQuery: '',
  prompt: '',
  finalOverride: null,
  showFinal: false,
  aspect: presets0[0].aspect,
  counts: {},
  results: [],
  currentId: null,
  starredOnly: false,
  groupBy: 'engine',
  gridBg: 'checker',
  cardSize: 'm',
  engineFilter: '',
  // 일괄 생성
  batchInput: 'list', // 'list' | 'csv'
  batchTab: 'input', // 'input' | 'queue'
  listText: '',
  csvText: '',
  jobId: null, // 대기열 표에 보여 줄 작업
  pausedJobs: new Set(),
  batchChecking: false,
  batchCheckedAt: 0,
  // 후처리·내보내기
  inspTab: 'info', // 'info' | 'post' | 'export'
  transparent: false, // 지원 모델에 투명 배경으로 생성 요청
  bgProgress: '',
  exporting: '',
  folder: null, // 연결한 프로젝트 폴더(File System Access 핸들)
  // Flow 연계(PRD F6)와 기준 이미지(F12)
  flowFolder: null, // 감시할 폴더(읽기)
  flowWatching: false,
  refId: null, // 기준 이미지로 정한 결과
};

/** Flow·가져온 이미지용 엔진 정보(앱이 호출하지 않는 무료 엔진) */
const FLOW_OPT = { engine: 'flow', provider: 'Google Flow', model: 'flow', label: 'Flow' };
const IMPORT_OPT = { engine: 'import', provider: '가져온 이미지', model: 'import', label: '가져온 이미지' };
/** 같은 엔진으로 다시 생성할 수 없는 결과(앱 밖에서 만든 이미지) */
const isOutside = (r) => r?.engine === 'flow' || r?.engine === 'import';

// 기본 선택: 저가 모델 1장
{
  const budget = state.settings.engines.openrouter.models.find((m) => m.enabled && m.slot === 'budget')
    || state.settings.engines.openrouter.models.find((m) => m.enabled);
  if (budget) state.counts[`openrouter:${budget.id}`] = state.settings.defaults.count;
}

let generating = false;
let lastStartAt = 0;
const urls = new Map(); // blobKey -> objectURL (화면 전용)

const adapters = {
  openrouter: createOpenRouterAdapter({ getKey: keys.getKey, getCatalog: () => catalogMap }),
  gemini: createGeminiAdapter({ getKey: keys.getKey }),
  cloudflare: createCloudflareAdapter({ getKey: keys.getKey, getWorkerUrl: () => state.settings.engines.cloudflare.workerUrl }),
};
const batchClient = createGeminiBatchClient({ getKey: keys.getKey });
/** 결과 엔진 → 키·어댑터 이름. OpenRouter 무료 모델도 OpenRouter 키를, Gemini 배치는 Gemini 키를 씁니다. */
const keyEngine = (engine) => (engine === 'openrouter-free' ? 'openrouter' : engine === 'gemini-batch' ? 'gemini' : engine);
let catalogMap = toCatalogMap(state.catalog);
// 무료·유료 OpenRouter는 같은 계정이므로 동시 처리 수를 함께 셉니다.
const limiter = createLimiter((engine) => state.settings.defaults.concurrency[engine] || 2);
const runner = createRunner({
  limiter,
  limiterKey: keyEngine,
  adapterFor: (engine) => adapters[keyEngine(engine)],
  getResult: (id) => getResult(id),
  isPaused: (jobId) => state.pausedJobs.has(jobId),
  // OpenRouter 무료 모델은 분당 20회 한도라 3.1초 간격으로 시작합니다.
  minIntervalMs: (engine) => (engine === 'openrouter-free' ? 3100 : 0),
  getReference: (r0) => referenceOf(r0),
});

function toCatalogMap(c) {
  return new Map((c?.models || []).map((m) => [m.id, m]));
}

// ───────── 파생 값 ─────────
export function preset() {
  return findPreset(state.presetId, state.presets);
}

function freeModelName(id) {
  const m = catalogMap.get(id);
  const name = (m?.name || id).replace(/\s*\(free\)\s*$/i, '');
  return name.includes(':') ? name.split(':').slice(1).join(':').trim() : name;
}

/** 엔진 선택지. includeBatch면 Gemini 배치(반값, 최대 24시간)도 넣습니다. */
function engineOptions({ includeBatch = true } = {}) {
  const opts = state.settings.engines.openrouter.models.filter((m) => m.enabled).map((m) => ({
    key: `openrouter:${m.id}`, engine: 'openrouter', provider: 'OpenRouter', model: m.id, label: m.label,
    free: false, unitCostUsd: m.unitCostUsd, costIsEstimate: m.costIsEstimate,
  }));
  const free = state.catalog?.free || [];
  const freeLeft = OR_FREE_DAILY_LIMIT - orFreeToday(state.usage);
  if (free.length) {
    for (const id of free) {
      opts.push({
        key: `openrouter-free:${id}`, engine: 'openrouter-free', provider: 'OpenRouter 무료', model: id,
        label: freeModelName(id), free: true, unitCostUsd: 0,
        disabled: freeLeft <= 0, note: freeLeft <= 0 ? '오늘 한도 끝' : '',
      });
    }
  } else {
    opts.push({
      key: 'openrouter-free:none', engine: 'openrouter-free', provider: 'OpenRouter 무료', model: '', label: 'OR 무료 모델',
      free: true, disabled: true, note: state.catalogLoading ? '확인 중' : '현재 없음',
    });
  }
  const gm = state.settings.engines.gemini.models.filter((x) => x.enabled);
  for (const m of gm) {
    opts.push({
      key: `gemini:${m.id}`, engine: 'gemini', provider: 'Gemini', model: m.id, label: m.label,
      free: false, unitCostUsd: m.unitCostUsd, costIsEstimate: true,
    });
  }
  if (includeBatch) {
    for (const m of gm) {
      opts.push({
        key: `gemini-batch:${m.id}`, engine: 'gemini-batch', provider: 'Gemini 배치', model: m.id, label: `${m.label} 배치`,
        free: false, unitCostUsd: Math.round(m.unitCostUsd * BATCH_PRICE_FACTOR * 1e6) / 1e6, costIsEstimate: true,
        hint: '반값. 결과는 길게는 24시간 뒤에 받아옵니다. 탭을 닫아도 다시 열면 이어서 받습니다.',
      });
    }
  }
  const cf = state.settings.engines.cloudflare;
  const cfLeft = CF_DAILY_NEURONS - cfNeuronsToday(state.usage);
  for (const m of cf.models.filter((x) => x.enabled)) {
    const note = !cf.workerUrl ? '설정 필요' : cfLeft < m.neuronsPerImage ? '오늘 한도 끝' : '';
    opts.push({
      key: `cloudflare:${m.id}`, engine: 'cloudflare', provider: 'Cloudflare', model: m.id, label: m.label,
      free: true, unitCostUsd: 0, neuronsPerImage: m.neuronsPerImage, squareOnly: m.squareOnly,
      disabled: Boolean(note), note,
      hint: !cf.workerUrl ? '설정 > Cloudflare에서 Worker 주소를 넣어 주세요.' : m.squareOnly ? '정사각형(1:1)으로만 만듭니다.' : '',
    });
  }
  return opts;
}

/** 프롬프트 카드의 엔진 칩: 일괄 생성 화면에서만 Gemini 배치를 보여 줍니다. */
const chipOptions = () => engineOptions({ includeBatch: state.view === 'batch' });

function picks() {
  return chipOptions().filter((o) => !o.disabled && (state.counts[o.key] || 0) > 0)
    .map((o) => ({ ...o, count: state.counts[o.key] }));
}

function finalPrompt() {
  if (state.finalOverride !== null) return state.finalOverride.trim();
  return composePrompt(preset(), state.prompt);
}

function singleCheck() {
  const p = picks();
  const estimate = estimatePicks(p);
  if (!finalPrompt()) return { ok: false, reason: '', estimate, picks: p, empty: true };
  if (!p.length) return { ok: false, reason: '엔진을 하나 이상 골라 주세요.', estimate, picks: p };
  return { ...budgetFor(estimate), estimate, picks: p };
}

/** 일괄 생성: 입력 해석 → 작업 계획 → 예상 비용·한도 */
function batchCheck() {
  const parsed = state.batchInput === 'csv' ? parseCsv(state.csvText) : parseList(state.listText);
  const { plan, warnings } = buildPlan({
    items: parsed.items, picks: picks(), options: engineOptions(), presets: state.presets,
    preset: preset(), aspect: state.aspect, counts: state.counts,
  });
  const pp = planPicks(plan);
  const estimate = estimatePicks(pp);
  const reserved = reservedOf(state.results);
  const base = { estimate, picks: pp, plan, parsed, warnings, capacity: capacityLines({ usage: state.usage, settings: state.settings, picks: pp, reserved }) };
  if (!parsed.items.length) return { ...base, ok: false, reason: '', empty: true };
  if (!plan.length) return { ...base, ok: false, reason: '엔진을 하나 이상 골라 주세요(CSV의 engine 칸으로 정해도 됩니다).' };
  return { ...base, ...budgetFor(estimate) };
}

const generateCheck = () => (state.view === 'batch' ? batchCheck() : singleCheck());

/** 진행 중인 요청의 예상분까지 넣어 예산을 확인합니다. */
function budgetFor(estimate) {
  return checkBudget({ usage: state.usage, settings: state.settings, estimate, reserved: reservedOf(state.results) });
}

/** 화면에 보일 이미지 주소. 배경 제거본을 쓰기로 했으면 그쪽(original이면 항상 원본) */
function urlFor(r, { original = false } = {}) {
  if (!r?.blobKey) return '';
  if (!original && r.useBg && r.bgBlobKey && urls.has(r.bgBlobKey)) return urls.get(r.bgBlobKey);
  return urls.get(r.blobKey) || '';
}

async function ensureUrl(r) {
  for (const key of [r.blobKey, r.bgBlobKey]) {
    if (!key || urls.has(key)) continue;
    const blob = await db.getBlob(key).catch(() => null);
    if (blob) urls.set(key, URL.createObjectURL(blob));
  }
}

/** 내보낼 원본(또는 배경 제거본) Blob */
async function blobOf(r, { original = false } = {}) {
  const key = !original && r.useBg && r.bgBlobKey ? r.bgBlobKey : r.blobKey;
  let b = key ? await db.getBlob(key).catch(() => null) : null;
  if (!b && urls.get(key)) b = await fetch(urls.get(key)).then((x) => x.blob()).catch(() => null);
  if (!b) throw new Error('이미지를 찾지 못했습니다. 다시 생성해 주세요.');
  return b;
}

/** {index}: 완료 이미지 전체에서 만든 순서의 번호. 어떤 방법으로 내보내도 같은 이미지는 같은 번호입니다. */
function exportIndex(r) {
  return exportList('all').findIndex((x) => x.id === r.id) + 1;
}

const presetOf = (r) => state.presets.find((p) => p.id === r.presetId) || { id: r.presetId || '', name: r.presetId || '' };

/** 내보낼 대상(만든 순서). current: 고른 1장, starred: ★, all: 완료 전체 */
function exportList(target = state.settings.export.target) {
  const done = state.results.filter((r) => r.status === 'done');
  const list = target === 'current' ? done.filter((r) => r.id === state.currentId) : target === 'starred' ? done.filter((r) => r.starred) : done;
  return [...list].sort((a, b) => a.createdAt - b.createdAt);
}

/** 작업(일괄 생성 한 번) 집계 */
function jobStats(jobId) {
  const rs = state.results.filter((r) => r.jobId === jobId);
  const n = (s) => rs.filter((r) => r.status === s).length;
  return {
    total: rs.length, done: n('done'), failed: n('failed'), running: n('running'), queued: n('queued'),
    batchWaiting: rs.filter((r) => r.status === 'running' && r.engine === 'gemini-batch').length,
    usd: rs.reduce((s, r) => s + (r.status === 'done' && r.costUsd > 0 ? r.costUsd : 0), 0),
    paused: state.pausedJobs.has(jobId),
  };
}

/** 대기열 표에서 고를 수 있는 작업 목록(최근 것부터) */
function jobList() {
  const seen = new Map();
  for (const r of state.results) {
    if (!r.jobId || seen.has(r.jobId)) continue;
    seen.set(r.jobId, { id: r.jobId, label: r.jobLabel || r.jobId, createdAt: r.createdAt });
  }
  return [...seen.values()].sort((a, b) => b.createdAt - a.createdAt);
}

// ───────── 저장 ─────────
function persistSettings() {
  saveSettings(state.settings);
}

function recordUsage(entry) {
  state.usage = addUsage(state.usage, entry);
  saveUsage(state.usage);
  header();
  prompt.sync(); // 남은 한도에 따라 칩·생성 버튼이 바뀝니다.
}

// ───────── 결과 ─────────
let seq = 0;
function newId() {
  return `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function newJob(kind) {
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return { jobId: `job-${newId()}`, jobLabel: `${kind} · ${d.getMonth() + 1}/${d.getDate()} ${hhmm}` };
}

function getResult(id) {
  return state.results.find((r) => r.id === id);
}

function patchResult(id, patch, { save = true } = {}) {
  const i = state.results.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const r = { ...state.results[i], ...patch, v: (state.results[i].v || 0) + 1 };
  state.results[i] = r;
  if (save) db.putResult(r).catch(storageFailed);
  scheduleRefresh(id);
  return r;
}

// 결과가 한꺼번에 많이 바뀌어도(일괄 생성) 화면은 한 프레임에 한 번만 다시 그립니다.
let refreshQueued = false;
let refreshInspector = false;
function scheduleRefresh(id) {
  if (id === state.currentId) refreshInspector = true;
  if (refreshQueued) return;
  refreshQueued = true;
  requestAnimationFrame(() => {
    refreshQueued = false;
    results.update();
    toolbar();
    if (state.view === 'batch' && state.batchTab === 'queue') prompt.syncQueue();
    if (refreshInspector) { refreshInspector = false; inspector(); }
  });
}

function setBgProgress(text) {
  if (state.bgProgress === text) return;
  state.bgProgress = text;
  // 진행률이 바뀔 때마다 인스펙터 전체를 다시 그리면 조작이 끊기므로 글자만 바꿉니다.
  const el = document.getElementById('insp-bg-progress');
  if (el && text) el.textContent = text;
  else scheduleRefresh(state.currentId);
}
function setExporting(text) {
  state.exporting = text;
  inspector();
}

let storageWarned = false;
function storageFailed() {
  if (storageWarned) return;
  storageWarned = true;
  toast('브라우저 저장 공간에 결과를 보관하지 못했습니다. 새로 고치면 사라질 수 있으니 필요한 이미지는 내려받아 두세요.', { kind: 'error' });
}

function makeResult(opt, extra = {}) {
  return {
    id: newId(),
    sessionId: 'current',
    jobId: null,
    jobLabel: '',
    name: '',
    prompt: state.prompt.trim(),
    finalPrompt: finalPrompt(),
    presetId: state.presetId,
    removeBg: preset().removeBg || 'no',
    transparent: state.transparent,
    engine: opt.engine,
    provider: opt.provider,
    model: opt.model,
    modelLabel: opt.label,
    unitCostUsd: opt.unitCostUsd || 0,
    neuronsPerImage: opt.neuronsPerImage || 0,
    squareOnly: Boolean(opt.squareOnly),
    aspect: state.aspect,
    sentAspect: null,
    status: 'queued',
    blobKey: null,
    mime: '',
    width: 0,
    height: 0,
    costUsd: null,
    costIsEstimate: false,
    durationMs: 0,
    startedAt: 0,
    createdAt: Date.now(),
    starred: false,
    error: null,
    retryNote: '',
    batchName: null,
    batchIndex: 0,
    // 후처리: 배경 제거본(bgBlobKey)과 사용 여부, 자르기
    bgBlobKey: null,
    useBg: false,
    bgStatus: '', // '' | 'queued' | 'running'
    bgError: '',
    crop: null,
    // 기준 이미지(PRD F12): 참조 이미지를 받는 엔진에만 붙입니다.
    refId: state.refId && refSupported(opt) ? state.refId : null,
    v: 0,
    ...extra,
  };
}

/** 참조 이미지를 함께 보낼 수 있는 엔진: Gemini 즉시 모드, input_references를 받는 OpenRouter 모델 */
function refSupported(opt) {
  if (opt?.engine === 'gemini') return true;
  if (opt?.engine === 'openrouter' || opt?.engine === 'openrouter-free') return Boolean(catalogMap.get(opt.model)?.params?.includes('input_references'));
  return false;
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// 같은 기준 이미지를 여러 장에 보내므로 한 번만 줄여 둡니다(긴 변 1024px JPEG).
let refCache = { key: '', promise: null };
let refMissingWarned = false;
function referenceOf(r0) {
  const ref = getResult(r0.refId);
  if (!ref || ref.status !== 'done') {
    patchResult(r0.id, { refMissing: true });
    if (!refMissingWarned) {
      refMissingWarned = true;
      toast('기준 이미지가 지워져 화풍 맞추기 없이 프롬프트만 보냈습니다. 기준 이미지를 다시 정해 주세요.', { kind: 'error', onClose: () => { refMissingWarned = false; } });
    }
    return null;
  }
  const key = `${ref.id}|${ref.v}|${ref.useBg}`;
  if (refCache.key !== key) {
    const promise = (async () => {
      const blob = await blobOf(ref);
      const scale = Math.min(1, 1024 / Math.max(ref.width || 1024, ref.height || 1024));
      const c = await renderCanvas(blob, { width: Math.round((ref.width || 1024) * scale), height: Math.round((ref.height || 1024) * scale), fit: 'stretch', fill: '#ffffff' });
      return { mime: 'image/jpeg', data: await blobToBase64(await canvasToBlob(c, 'image/jpeg', 0.9)) };
    })();
    refCache = { key, promise };
    promise.catch(() => { if (refCache.promise === promise) refCache = { key: '', promise: null }; });
  }
  return refCache.promise;
}

function imageSize(blob) {
  return createImageBitmap(blob).then((b) => { const s = { width: b.width, height: b.height }; b.close?.(); return s; }).catch(() => ({ width: 0, height: 0 }));
}

/** 결과 하나의 사용량을 기록하고, 기록한 금액을 돌려줍니다. costUsd가 null이면 장당 예상값을 씁니다. */
function recordResultUsage(r0, costUsd) {
  if (r0.engine === 'cloudflare') {
    recordUsage({ engine: 'cloudflare', neurons: r0.neuronsPerImage });
    return 0;
  }
  if (r0.engine === 'openrouter-free') {
    recordUsage({ engine: 'openrouter-free', free: true });
    if (costUsd > 0) {
      recordUsage({ engine: 'openrouter', usd: costUsd });
      toast(`무료로 표시된 모델(${r0.modelLabel})에서 $${fmtUsd(costUsd)}가 청구되었습니다. 유료 사용량에 넣었습니다.`, { kind: 'error' });
      return costUsd;
    }
    return 0;
  }
  const usd = costUsd ?? r0.unitCostUsd;
  recordUsage({ engine: keyEngine(r0.engine), usd });
  return usd;
}

/** 생성된 이미지를 저장하고 결과를 완료로 바꿉니다. */
async function finishResult(id, out, started, r0) {
  const costUsd = recordResultUsage(r0, out.costUsd);
  // 이미 사용량에 들어감 → 예약분에서 빼고, 바로 저장해 탭을 닫아도 두 번 기록하지 않게 합니다.
  if (getResult(id)) patchResult(id, { settled: true });
  const costIsEstimate = !isFreeEngine(r0.engine) && out.costUsd == null;
  if (!getResult(id)) return;
  const blobKey = id;
  const { width, height } = await imageSize(out.blob);
  if (!getResult(id)) return;
  // 저장소가 늦거나 막혀도(다른 탭 등) 결과는 먼저 화면에 보여 줍니다.
  urls.set(blobKey, URL.createObjectURL(out.blob));
  patchResult(id, { status: 'done', blobKey, mime: out.mime, width, height, costUsd, costIsEstimate, sentAspect: out.sentAspect || r0.aspect, durationMs: Date.now() - started, retryNote: '' });
  await db.putBlob(blobKey, out.blob).catch(storageFailed);
  if (!getResult(id)) db.deleteBlob(blobKey).catch(() => {}); // 저장 중에 삭제됨
}

/** 즉시 모드 결과 하나를 실행기에 맡깁니다. */
async function runResult(id) {
  const o = await runner.run(id, {
    onStart: (started) => patchResult(id, { status: 'running', startedAt: started, retryNote: '', error: null }),
    onRetry: (n, err, ms) => patchResult(id, { retryNote: `${err.message} (재시도 ${n}/3, ${ms / 1000}초 뒤)` }, { save: false }),
  });
  if (o.kind === 'done') return finishResult(id, o.out, o.started, o.r0);
  if (o.kind !== 'failed') return;
  const { err, started, r0 } = o;
  // 생성이 끝난 뒤 실패(받기 실패·시간 초과·보낸 뒤 취소 등)는 비용이 나갔을 수 있어 사용량에 넣습니다.
  if (err?.charged) recordResultUsage(r0, err.chargedUsd);
  // 그사이 다시 시도해 새 실행이 맡았으면(시작 시각이 다르면) 덮어쓰지 않습니다.
  const cur = getResult(id);
  if (!cur || cur.startedAt !== started) return;
  const aborted = err?.code === 'aborted' && !err?.charged;
  patchResult(id, {
    status: 'failed',
    error: aborted ? '생성을 취소했습니다.' : (err?.message || '알 수 없는 오류가 났습니다. 다시 시도해 주세요.'),
    errorCode: err?.code || '',
    durationMs: Date.now() - started,
    retryNote: '',
  });
  if (err?.code === 'cf-quota' && err?.quotaConfirmed) {
    // 실제로 한도가 끝났으므로 오늘 남은 추정치를 0으로 맞춥니다(칩이 '오늘 한도 끝'으로 바뀜).
    const left = CF_DAILY_NEURONS - cfNeuronsToday(state.usage);
    if (left > 0) recordUsage({ engine: 'cloudflare', neurons: left });
  }
  if (err?.code === 'bad-key') problem(err.code, err.message, { label: '키 다시 넣기', run: () => actions.openKeys({ focus: keyEngine(r0.engine) }) });
  if (err?.code === 'cf-setup') problem(err.code, err.message, { label: 'Cloudflare 설정 열기', run: () => actions.openSettings('set-cf') });
}

// ───────── Gemini 배치 ─────────

/** queued 상태의 Gemini 배치 결과를 모델별로 묶어 제출합니다(한 묶음 최대 200개). */
let sessionGen = 0; // 세션 비우기마다 늘어 진행 중이던 제출을 멈춥니다.

async function submitBatches(ids) {
  const gen = sessionGen;
  const list = ids.map(getResult).filter((r) => r?.engine === 'gemini-batch' && r.status === 'queued');
  const byModel = new Map();
  for (const r of list) byModel.set(r.model, [...(byModel.get(r.model) || []), r.id]);
  for (const [model, rids] of byModel) {
    for (let i = 0; i < rids.length; i += MAX_BATCH_REQUESTS) {
      if (gen !== sessionGen) return;
      // 앞 묶음을 제출하는 사이 취소·삭제된 항목은 빼고 보냅니다.
      const chunk = rids.slice(i, i + MAX_BATCH_REQUESTS).map(getResult).filter((r) => r?.status === 'queued');
      if (!chunk.length) continue;
      const now = Date.now();
      for (const r of chunk) patchResult(r.id, { status: 'running', startedAt: now, submitting: true, retryNote: '배치 제출 중…', error: null });
      try {
        const { name } = await batchClient.submit(model, chunk.map((r) => ({ key: r.id, prompt: r.finalPrompt, aspect: r.aspect })));
        let cancelAfter = gen !== sessionGen;
        chunk.forEach((r, k) => {
          if (getResult(r.id)?.cancelRequested) cancelAfter = true;
          patchResult(r.id, { batchName: name, batchIndex: k, batchSize: chunk.length, submitting: false, retryNote: '배치 처리 중 · 길게는 24시간 걸립니다' });
        });
        // 제출하는 동안 취소를 눌렀으면 이름을 받자마자 묶음 전체를 취소합니다.
        if (cancelAfter) cancelBatch(name, { quiet: gen !== sessionGen });
      } catch (err) {
        // 연결이 끊기거나 시간이 지나면 서버에는 제출됐을 수 있습니다. 다시 제출하면 두 번 청구될 수 있어 따로 표시합니다.
        const unknown = err?.code === 'network';
        for (const r of chunk) {
          patchResult(r.id, {
            status: 'failed', submitting: false, cancelRequested: false, retryNote: '',
            error: unknown ? err.message : `배치 제출에 실패했습니다. ${err?.message || ''}`.trim(),
            errorCode: unknown ? 'batch-unknown' : err?.code || 'gm-batch',
          });
        }
        if (err?.code === 'bad-key') problem(err.code, err.message, { label: '키 다시 넣기', run: () => actions.openKeys({ focus: 'gemini' }) });
      }
    }
  }
  scheduleBatchPoll(5_000);
}

/** 배치 하나의 예상 비용을 사용량에 넣습니다(결과를 받지 못해도 청구됐을 수 있을 때, 안전한 쪽). */
function chargeBatchEstimate(rs) {
  const usd = rs.filter((r) => !r.settled).reduce((n, r) => n + (Number(r.unitCostUsd) || 0), 0);
  if (usd > 0) recordUsage({ engine: 'gemini', usd });
  return usd;
}

const waitingBatches = () => state.results.filter((r) => r.engine === 'gemini-batch' && r.status === 'running' && r.batchName);

/** 제출된 배치들의 상태를 확인하고, 끝난 것은 결과를 채웁니다. */
async function checkBatches({ manual = false } = {}) {
  const waiting = waitingBatches();
  if (!waiting.length || state.batchChecking) return;
  if (!keys.hasKey('gemini')) {
    if (manual) {
      const have = await ensureKeys(['gemini']);
      if (!have?.has('gemini')) return;
    } else return;
  }
  state.batchChecking = true;
  prompt.syncQueue();
  const groups = new Map();
  for (const r of waitingBatches()) groups.set(r.batchName, [...(groups.get(r.batchName) || []), r]);
  try {
    for (const [name, rs] of groups) {
      // 결과에 key가 없을 때 제출 순서로 맞추므로, 제출 때의 위치로 배열을 만듭니다(지운 항목 자리는 비움).
      const keysAt = [];
      for (const r of rs) keysAt[r.batchIndex] = r.id;
      let st;
      try {
        st = await batchClient.status(name, keysAt);
      } catch (err) {
        if (manual) toast(`배치 상태를 확인하지 못했습니다. ${err?.message || ''} 인터넷 연결을 확인하고 잠시 후 다시 확인해 주세요. 앱이 1분마다 자동으로도 확인합니다.`.replace(/\s+/g, ' '), { kind: 'error' });
        continue;
      }
      // 48시간이 지나도 끝나지 않았거나 서버에서 사라진 배치는 더 기다리지 않습니다.
      const tooOld = Date.now() - (rs[0].startedAt || 0) > 49 * 3600_000;
      if (st.state === 'missing' || ((st.state === 'pending' || st.state === 'running') && tooOld)) {
        for (const r of rs) patchResult(r.id, { status: 'failed', error: `${st.error || '48시간이 지나 배치를 더 기다리지 않습니다.'} 다시 시도하거나 다른 엔진을 써 주세요.`, errorCode: 'batch-missing', retryNote: '' });
        continue;
      }
      if (st.state === 'pending' || st.state === 'running') {
        const t = new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
        for (const r of rs) patchResult(r.id, { retryNote: `배치 ${st.state === 'running' ? '처리 중' : '대기 중'} · 마지막 확인 ${t}` }, { save: false });
        continue;
      }
      if (!st.results) {
        // 끝났다는데 결과를 찾지 못했으면 청구는 됐을 수 있어 예상 비용을 사용량에 넣습니다.
        const charged = st.resultsMissing ? chargeBatchEstimate(rs) : 0;
        const why = { failed: '배치가 실패했습니다.', cancelled: '배치를 취소했습니다.', expired: '48시간 안에 끝나지 않아 배치가 만료되었습니다.' }[st.state];
        for (const r of rs) {
          patchResult(r.id, {
            status: 'failed', settled: charged > 0 || r.settled, retryNote: '', errorCode: `batch-${st.state}`,
            error: `${why} ${st.error || ''} ${charged ? '예상 비용을 사용량에 넣었습니다.' : ''} 다시 시도하거나 다른 엔진을 써 주세요.`.replace(/\s+/g, ' ').trim(),
          });
        }
        continue;
      }
      for (const r of rs) {
        const item = st.results.get(r.id);
        if (item?.blob) {
          await finishResult(r.id, { blob: item.blob, mime: item.mime, costUsd: null, sentAspect: r.aspect }, r.startedAt, r);
        } else {
          const cancelled = st.state === 'cancelled' && !item;
          patchResult(r.id, {
            status: 'failed', retryNote: '', errorCode: cancelled ? 'batch-cancelled' : 'batch-item',
            error: cancelled ? 'Gemini 배치를 취소했습니다.' : item?.error || '배치 결과에 이 항목이 없습니다. 다시 시도해 주세요.',
          });
        }
      }
      const done = rs.filter((r) => getResult(r.id)?.status === 'done').length;
      toast(`Gemini 배치 결과를 받았습니다. ${done}장 완료${rs.length - done ? `, ${rs.length - done}장 실패` : ''}.`);
    }
  } finally {
    state.batchChecking = false;
    state.batchCheckedAt = Date.now();
    prompt.syncQueue();
    scheduleBatchPoll();
  }
}

let pollTimer = 0;
/** 기다리는 배치가 있고 키가 있으면 1분마다 확인합니다. */
function scheduleBatchPoll(ms = 60_000) {
  clearTimeout(pollTimer);
  if (!waitingBatches().length) return;
  pollTimer = setTimeout(() => { if (keys.hasKey('gemini')) checkBatches(); else scheduleBatchPoll(); }, ms);
}

/** queued 결과들을 실행합니다(즉시 모드는 실행기, Gemini 배치는 묶어서 제출). */
function dispatch(ids) {
  const batch = [];
  for (const id of ids) {
    const r = getResult(id);
    if (!r || r.status !== 'queued') continue;
    if (r.engine === 'gemini-batch') batch.push(id);
    else runResult(id);
  }
  if (batch.length) submitBatches(batch);
}

// 같은 문제가 여러 카드에서 한꺼번에 나도 안내는 한 번만 띄웁니다.
const problemShown = new Set();
function problem(code, message, action) {
  if (problemShown.has(code)) return;
  problemShown.add(code);
  toast(message, { kind: 'error', action: { label: action.label, run: () => { problemShown.delete(code); action.run(); } }, onClose: () => problemShown.delete(code) });
}

const keyDialogOpts = (opts = {}) => ({ getWorkerUrl: () => state.settings.engines.cloudflare.workerUrl, ...opts });

/**
 * 필요한 키(엔진 이름 목록)가 없으면 키 입력 창을 엽니다.
 * 키가 있는 엔진 이름 Set을 돌려주고, 창을 취소하면 null을 돌려줍니다.
 */
async function ensureKeys(needed) {
  const need = [...new Set(needed)];
  const missing = need.filter((k) => !keys.hasKey(k));
  if (missing.length) {
    const ok = await openKeyDialog(keyDialogOpts({
      focus: missing[0],
      reason: `${missing.map((k) => KEY_LABELS[k]).join(', ')} ${missing.length > 1 ? '키들이' : '키가'} 필요합니다.`,
    }));
    header();
    if (!ok) return null;
  }
  return new Set(need.filter((k) => keys.hasKey(k)));
}

/** 예산 확인(동기). 통과하지 못하면 이유를 알립니다. */
function budgetOk(est) {
  const b = budgetFor(est);
  if (!b.ok) toast(b.reason, { kind: 'error' });
  return b.ok;
}

const estimateOf = (rs) => estimatePicks(rs.map((r) => ({ engine: r.engine, unitCostUsd: r.unitCostUsd, neuronsPerImage: r.neuronsPerImage, count: 1 })));

function skippedToast(skipped, count) {
  if (!skipped.length) return;
  const names = [...new Set(skipped.map((e) => KEY_LABELS[keyEngine(e)]))].join(', ');
  toast(`${names} 키가 없어 ${count}장은 건너뛰었습니다.`);
}

/** 새 결과를 목록에 넣고(맨 앞, 또는 원래 결과 바로 뒤) 저장한 뒤 실행합니다. */
function addAndRun(created, { after = null, select = true } = {}) {
  if (!created.length) return;
  lastStartAt = Date.now();
  if (after) {
    for (const n of created) {
      const idx = state.results.findIndex((x) => x.id === n.sourceId);
      if (idx >= 0) state.results.splice(idx + 1, 0, n); else state.results.unshift(n);
    }
  } else state.results = [...created, ...state.results];
  if (select) state.currentId = created[0].id;
  for (const r of created) db.putResult(r).catch(storageFailed);
  results.update();
  toolbar();
  inspector();
  dispatch(created.map((r) => r.id));
}

// ───────── 동작 ─────────
const actions = {
  navigate(view) {
    if (view === state.view) return;
    // 일괄 생성은 프롬프트별 보기(행 = 프롬프트, 열 = 엔진)로 시작합니다(DESIGN 6.7).
    if (view === 'batch') state.groupBy = 'prompt';
    else if (view === 'work' && state.view === 'batch') state.groupBy = 'engine';
    state.view = view;
    renderAll();
  },

  setTheme(theme) {
    state.settings.theme = applyTheme(theme);
    persistSettings();
    renderAll();
  },

  selectPreset(id) {
    const p = findPreset(id, state.presets);
    state.presetId = p.id;
    state.aspect = p.aspect;
    state.finalOverride = null;
    presets();
    prompt.sync();
  },

  setPresetQuery(q) {
    state.presetQuery = q;
    presets();
  },

  setPrompt(text) {
    state.prompt = text;
    state.finalOverride = null;
    prompt.syncFinal();
    prompt.syncGenerate();
  },

  setFinalOverride(text) {
    state.finalOverride = text;
    prompt.syncGenerate();
  },

  resetFinal() {
    state.finalOverride = null;
    prompt.syncFinal();
    prompt.syncGenerate();
  },

  toggleFinal() {
    state.showFinal = !state.showFinal;
    prompt.syncFinal();
  },

  setCount(key, n) {
    state.counts[key] = Math.max(0, Math.min(4, n | 0));
    prompt.sync();
  },

  toggleEngine(key) {
    state.counts[key] = (state.counts[key] || 0) > 0 ? 0 : state.settings.defaults.count;
    prompt.sync();
  },

  setAspect(a) {
    state.aspect = a;
    prompt.sync();
  },

  // ── 입력 방식(한 줄 · 목록 · CSV)과 대기열 탭 ──
  setInputMode(mode) {
    if (mode === 'single') { actions.navigate('work'); return; }
    state.batchInput = mode;
    state.batchTab = 'input';
    if (state.view !== 'batch') actions.navigate('batch');
    else prompt.render();
  },

  showQueue() {
    state.batchTab = 'queue';
    if (!state.jobId) state.jobId = jobList()[0]?.id || null;
    if (state.view !== 'batch') actions.navigate('batch');
    else prompt.render();
  },

  setListText(t) { state.listText = t; prompt.syncGenerate(); },
  setCsvText(t) { state.csvText = t; prompt.syncGenerate(); },
  selectJob(jobId) { state.jobId = jobId; prompt.syncQueue(); },

  async generate() {
    if (state.view === 'batch') { if (state.batchTab === 'input') actions.startBatch(); return; }
    // 키 입력을 기다리는 동안이나 방금(0.8초 안) 시작했으면 무시합니다(실수로 두 번 눌러 같은 작업이 두 번 나가지 않게).
    if (generating || Date.now() - lastStartAt < 800) return;
    generating = true;
    try {
      const chk0 = singleCheck();
      if (!chk0.ok) { if (chk0.reason) toast(chk0.reason, { kind: 'error' }); return; }
      const have = await ensureKeys(chk0.picks.map((p) => keyEngine(p.engine)));
      if (!have) return;
      // 키 입력을 기다리는 동안 상태가 바뀌었을 수 있어 다시 확인합니다.
      const chk = singleCheck();
      if (!chk.ok) { if (chk.reason) toast(chk.reason, { kind: 'error' }); return; }
      const ready = chk.picks.filter((p) => have.has(keyEngine(p.engine)));
      const skipped = chk.picks.filter((p) => !have.has(keyEngine(p.engine)));
      if (!ready.length) { toast('키가 없어 시작하지 못했습니다. 키 입력 창에서 키를 넣어 주세요.', { kind: 'error' }); return; }
      skippedToast(skipped.map((p) => p.engine), skipped.reduce((n, p) => n + p.count, 0));
      const created = [];
      for (const p of ready) for (let i = 0; i < p.count; i++) created.push(makeResult(p));
      addAndRun(created);
    } finally {
      generating = false;
    }
  },

  /** 일괄 생성 시작: 계획 → 키 → 다시 확인 → 결과 만들기(같은 작업 ID) → 실행 */
  async startBatch() {
    if (generating || Date.now() - lastStartAt < 800) return;
    generating = true;
    try {
      const chk0 = batchCheck();
      if (!chk0.ok) { if (chk0.reason) toast(chk0.reason, { kind: 'error' }); return; }
      const have = await ensureKeys(chk0.plan.map((p) => keyEngine(p.opt.engine)));
      if (!have) return;
      const chk = batchCheck();
      if (!chk.ok) { if (chk.reason) toast(chk.reason, { kind: 'error' }); return; }
      const ready = chk.plan.filter((p) => have.has(keyEngine(p.opt.engine)));
      const skipped = chk.plan.filter((p) => !have.has(keyEngine(p.opt.engine)));
      if (!ready.length) { toast('키가 없어 시작하지 못했습니다. 키 입력 창에서 키를 넣어 주세요.', { kind: 'error' }); return; }
      skippedToast(skipped.map((p) => p.opt.engine), skipped.reduce((n, p) => n + p.count, 0));
      const job = newJob('일괄');
      const created = [];
      // 입력 순서대로 만들어 목록 맨 앞에 넣습니다(화면 위에서부터 입력 순서).
      for (const p of ready) {
        for (let i = 0; i < p.count; i++) {
          created.push(makeResult(p.opt, {
            ...job, name: p.name, prompt: p.prompt, finalPrompt: p.finalPrompt, presetId: p.presetId, aspect: p.aspect, removeBg: p.removeBg,
          }));
        }
      }
      state.jobId = job.jobId;
      state.batchTab = 'queue';
      prompt.render();
      addAndRun(created);
      toast(`${created.length}장을 대기열에 넣었습니다.`);
    } finally {
      generating = false;
    }
  },

  pauseJob(jobId) {
    state.pausedJobs.add(jobId);
    prompt.syncQueue();
    toast('일시 정지했습니다. 이미 시작한 요청은 끝까지 진행합니다. Gemini 배치는 서버에서 계속 처리됩니다.');
  },

  resumeJob(jobId) {
    state.pausedJobs.delete(jobId);
    runner.wake();
    prompt.syncQueue();
  },

  /** 작업의 남은 것(대기·진행 중)을 취소합니다. Gemini 배치는 서버에 취소를 요청합니다. */
  async cancelJob(jobId) {
    const rs = state.results.filter((r) => r.jobId === jobId && (r.status === 'queued' || r.status === 'running'));
    if (!rs.length) return;
    if (!confirm(`남은 ${rs.length}장을 취소합니다. 이미 생성 중인 요청은 비용이 청구될 수 있습니다. 계속할까요?`)) return;
    state.pausedJobs.delete(jobId);
    const batches = new Set();
    for (const r of rs) {
      if (r.engine === 'gemini-batch' && r.batchName) { batches.add(r.batchName); continue; }
      actions.cancel(r.id, { quiet: true }); // 대기·생성 중·배치 제출 중 모두 처리
    }
    for (const name of batches) await cancelBatch(name);
    runner.wake();
  },

  /** 실패한 결과를 다시 시도합니다(여러 개를 한꺼번에). */
  async retryMany(ids) {
    const list = ids.map(getResult).filter((r) => r?.status === 'failed');
    if (!list.length) return;
    const unsure = list.filter((r) => r.errorCode === 'batch-unknown' || r.errorCode === 'interrupted-running');
    if (unsure.length && !confirm(`${unsure.length}장은 요청이 이미 처리됐을 수 있습니다(연결 끊김·탭 닫기). 다시 보내면 두 번 청구될 수 있습니다. 계속할까요?`)) return;
    if (!budgetOk(estimateOf(list))) return;
    const have = await ensureKeys(list.map((r) => keyEngine(r.engine)));
    if (!have) return;
    const ready = list.map((r) => getResult(r.id)).filter((r) => r?.status === 'failed' && have.has(keyEngine(r.engine)));
    const skipped = list.filter((r) => !have.has(keyEngine(r.engine)));
    skippedToast(skipped.map((r) => r.engine), skipped.length);
    if (!ready.length) return;
    // 키 창을 기다리는 사이 다른 요청이 예약됐을 수 있으므로 await 없이 바로 확인하고 대기 상태로 바꿉니다.
    if (!budgetOk(estimateOf(ready))) return;
    let unpaused = false;
    for (const r of ready) {
      if (r.jobId && state.pausedJobs.delete(r.jobId)) unpaused = true;
      patchResult(r.id, { status: 'queued', error: null, errorCode: '', retryNote: '', settled: false, batchName: null, submitting: false, cancelRequested: false });
    }
    // 다시 시도하면서 작업의 일시 정지를 풀었으므로 기다리던 나머지도 깨웁니다.
    if (unpaused) runner.wake();
    dispatch(ready.map((r) => r.id));
  },

  retry(id) { return actions.retryMany([id]); },

  retryFailed(jobId) {
    return actions.retryMany(state.results.filter((r) => r.jobId === jobId && r.status === 'failed').map((r) => r.id));
  },

  /** 같은 프롬프트·프리셋으로 다른 엔진(모델)에서 새로 만듭니다. 여러 장이면 새 작업으로 묶습니다. */
  async regenerateMany(ids, optKey) {
    const all = ids.map(getResult).filter(Boolean);
    const srcs = all.filter((r) => r.finalPrompt && r.status !== 'waiting');
    const opt = engineOptions().find((o) => o.key === optKey);
    if (all.length && all.every((r) => r.status === 'waiting')) { toast('Flow 결과를 기다리는 카드입니다. 이미지를 가져온 뒤 다시 만들거나, 위에서 [생성하기]를 눌러 주세요.'); return; }
    if (all.length && !srcs.length) { toast('프롬프트가 없는 이미지(끌어다 놓거나 붙여 넣은 이미지)는 다시 만들 수 없습니다. 위 입력칸에 프롬프트를 쓰고 [생성하기]를 눌러 주세요.'); return; }
    if (!srcs.length || !opt) return;
    if (opt.disabled) { toast(`${opt.label}: ${opt.hint || opt.note || '지금은 쓸 수 없습니다.'}`, { kind: 'error' }); return; }
    const est = estimatePicks([{ ...opt, count: srcs.length }]);
    if (!budgetOk(est)) return;
    const have = await ensureKeys([keyEngine(opt.engine)]);
    if (!have?.has(keyEngine(opt.engine))) return;
    const alive = srcs.filter((r) => getResult(r.id));
    if (!alive.length) return;
    if (!budgetOk(estimatePicks([{ ...opt, count: alive.length }]))) return;
    const job = alive.length > 1 || opt.engine === 'gemini-batch' ? newJob('다시 생성') : null;
    const created = alive.map((r) => makeResult(opt, {
      ...(job || { jobId: r.jobId, jobLabel: r.jobLabel }),
      sourceId: r.id, name: r.name, prompt: r.prompt, finalPrompt: r.finalPrompt, presetId: r.presetId, aspect: r.aspect, removeBg: r.removeBg, transparent: Boolean(r.transparent),
      // 원본에 쓴 기준 이미지가 없으면 지금 정한 기준 이미지를 씁니다.
      refId: [r.refId, state.refId].find((x) => x && x !== r.id && getResult(x)?.status === 'done' && refSupported(opt)) || null,
    }));
    if (job) state.jobId = job.jobId;
    addAndRun(created, { after: true });
    if (alive.length > 1) toast(`${alive.length}장을 ${opt.label}(으)로 다시 만듭니다.`);
  },

  regenerateWith(id, optKey) { return actions.regenerateMany([id], optKey); },

  regenerate(id) {
    const r = getResult(id);
    if (!r) return;
    if (isOutside(r)) { toast('앱 밖에서 만든 이미지라 같은 엔진으로 다시 만들 수 없습니다. [다른 엔진으로]를 써 주세요.'); return; }
    const opt = engineOptions().find((o) => o.engine === r.engine && o.model === r.model);
    if (!opt) { toast('이 모델은 지금 목록에 없습니다. 설정에서 다시 켜거나 다른 엔진을 골라 주세요.', { kind: 'error' }); return; }
    actions.regenerateWith(id, opt.key);
  },

  cancel(id, { quiet = false } = {}) {
    const r = getResult(id);
    if (!r) return;
    if (r.engine === 'gemini-batch' && r.status === 'running' && !r.batchName) {
      // 제출 중: 작업 이름을 받자마자 묶음 전체를 취소합니다.
      patchResult(id, { cancelRequested: true, retryNote: '제출이 끝나면 취소합니다…' });
      return;
    }
    if (r.engine === 'gemini-batch' && r.batchName) {
      // 배치는 한 장만 따로 취소할 수 없습니다.
      const n = state.results.filter((x) => x.batchName === r.batchName && x.status === 'running').length;
      if (!quiet && !confirm(`Gemini 배치는 묶음 전체(${n}장)를 함께 취소합니다. 계속할까요?`)) return;
      cancelBatch(r.batchName);
      return;
    }
    runner.cancel(id);
    // 아직 차례를 기다리던 작업은 바로 '취소됨'으로 바꿉니다(시작 전이라 비용 없음).
    if (r.status === 'queued') patchResult(id, { status: 'failed', error: '생성을 취소했습니다.', errorCode: 'aborted' });
  },

  remove(id) {
    const r = getResult(id);
    if (!r) return;
    if (r.engine === 'gemini-batch' && r.status === 'running') {
      // 서버의 배치는 계속 처리되어 청구되므로 예상 비용을 사용량에 넣습니다.
      const usd = chargeBatchEstimate([r]);
      if (usd) toast(`배치는 서버에서 계속 처리되어 예상 비용 $${fmtUsd(usd)}를 사용량에 넣었습니다.`);
    }
    runner.cancel(id);
    state.results = state.results.filter((x) => x.id !== id);
    db.deleteResult(id).catch(() => {});
    for (const key of [r.blobKey, r.bgBlobKey]) {
      if (!key) continue;
      db.deleteBlob(key).catch(() => {});
      const u = urls.get(key);
      if (u) URL.revokeObjectURL(u);
      urls.delete(key);
    }
    if (state.currentId === id) state.currentId = state.results[0]?.id || null;
    if (state.refId === id) { state.refId = null; refCache = { key: '', promise: null }; prompt.sync(); }
    results.update();
    toolbar();
    inspector();
    prompt.syncQueue();
  },

  toggleStar(id) {
    const r = getResult(id);
    if (r) patchResult(id, { starred: !r.starred });
  },

  select(id) {
    if (state.currentId === id) return;
    state.currentId = id;
    results.update();
    inspector();
  },

  /** 확대 보기. url을 주면(후처리 미리보기) 그 이미지를 크게 보여 줍니다. */
  zoom(id, { url = '' } = {}) {
    const r = getResult(id);
    if (!r || r.status !== 'done') return;
    openLightbox({ items: [r], urlFor: url ? () => url : urlFor, bg: state.gridBg });
  },

  compareStarred() {
    const list = state.results.filter((r) => r.starred && r.status === 'done').slice(0, 4);
    if (list.length < 2) { toast('★ 표시한 완료 이미지가 2장 이상 있어야 나란히 볼 수 있습니다.'); return; }
    openLightbox({ items: list, urlFor, bg: state.gridBg });
  },

  /** 카드에서 바로 내려받기: 후처리 없이 지금 보이는 판(배경 제거본 또는 원본)을 이름 규칙대로 */
  async download(id, { original = false } = {}) {
    const r = getResult(id);
    if (!r || r.status !== 'done') return;
    try {
      const blob = await blobOf(r, { original });
      // 카드 내려받기(버튼·D 키)는 짧은 이름(PastenCreate_날짜_번호), [원본 내려받기]는 내보내기 탭의 이름 규칙을 씁니다.
      const ex = original ? state.settings.export : { ...state.settings.export, rule: QUICK_RULE, slug: false, digits: 2 };
      const p = presetOf(r);
      const idx = exportIndex(r);
      const base = renderName(ex.rule, {
        project: ex.project, preset: ex.slug ? p.id : p.name || p.id, name: r.name || r.prompt || p.id,
        index: idx, engine: r.modelLabel, w: r.width, h: r.height,
      }, ex);
      downloadBlob(blob, `${base}.${extOf(blob.type)}`);
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  },

  // ───── 후처리·내보내기 (PRD F7~F10) ─────
  setInspTab(tab) { state.inspTab = tab; inspector(); },
  setTransparent(v) { state.transparent = Boolean(v); prompt.sync(); },
  setBgQuality(q) { state.settings.bgQuality = q; persistSettings(); inspector(); },
  setRecipe(patch) { state.settings.output = normalizeRecipe({ ...state.settings.output, ...patch }); persistSettings(); inspector(); },
  // 글자 칸은 입력할 때마다 저장만 하고(render:false), 칸을 벗어날 때 다시 그립니다.
  setExport(patch, { render = true } = {}) { Object.assign(state.settings.export, patch); persistSettings(); if (render) inspector(); },
  setFavicon(patch, { render = true } = {}) { Object.assign(state.settings.favicon, patch); persistSettings(); if (render) inspector(); },
  setUseBg(id, v) { const r = getResult(id); if (r) patchResult(id, { useBg: Boolean(v && r.bgBlobKey) }); },
  setCrop(id, crop) { if (getResult(id)) patchResult(id, { crop }); },
  exportCount: (target) => exportList(target).length,

  /** 배경 제거(한 장 또는 여러 장). 한 장씩 차례로 처리하고, 원본은 그대로 둡니다. */
  async removeBg(ids) {
    const list = ids.map(getResult).filter((r) => r && r.status === 'done' && !r.bgBlobKey && !r.bgStatus);
    if (!list.length) { toast('배경을 지울 이미지가 없습니다. 이미 지운 이미지와 진행 중인 이미지는 건너뜁니다.'); return; }
    const quality = state.settings.bgQuality;
    const gen = sessionGen;
    for (const r of list) patchResult(r.id, { bgStatus: 'queued', bgError: '' }, { save: false });
    let ok = 0;
    let lastError = '';
    await Promise.all(list.map(async (r0) => {
      try {
        const src = await blobOf(r0, { original: true });
        const out = await removeBackground(src, {
          quality,
          onProgress: (pr) => {
            if (getResult(r0.id)?.bgStatus === 'queued') patchResult(r0.id, { bgStatus: 'running' }, { save: false });
            setBgProgress(progressText(pr, quality));
          },
        });
        const gone = () => !getResult(r0.id) || gen !== sessionGen; // 처리 중에 삭제됨·세션 비움
        if (gone()) return;
        const key = `${r0.id}:bg`;
        const saved = await db.putBlob(key, out).then(() => true, () => { storageFailed(); return false; });
        if (gone()) { db.deleteBlob(key).catch(() => {}); return; }
        const old = urls.get(key);
        if (old) URL.revokeObjectURL(old);
        urls.set(key, URL.createObjectURL(out));
        // 저장하지 못했으면 이 탭에서만 쓰고 기록에는 남기지 않습니다(새로 고치면 원본으로).
        patchResult(r0.id, { bgBlobKey: key, useBg: true, bgStatus: '', bgError: '' }, { save: saved });
        ok++;
      } catch (err) {
        lastError = err?.message || '배경 제거에 실패했습니다.';
        if (getResult(r0.id)) patchResult(r0.id, { bgStatus: '', bgError: lastError }, { save: false });
      }
    }));
    setBgProgress('');
    const failed = list.length - ok;
    if (failed) toast(`배경 제거 ${ok}장 완료, ${failed}장 실패. ${lastError} 실패한 이미지는 다시 눌러 시도하거나 품질을 "빠름"으로 바꿔 보세요.`, { kind: 'error' });
    else toast(`배경 제거 ${ok}장을 마쳤습니다. 원본은 그대로 남아 있어 [원본]으로 바꿔 볼 수 있습니다.`);
  },

  /** 고른 대상을 후처리해 내려받거나(1장이면 파일, 여러 장이면 ZIP) 프로젝트 폴더에 저장합니다. */
  async exportFiles(mode, { target, rule = null } = {}) {
    if (state.exporting) return;
    const list = exportList(target);
    if (!list.length) { toast('내보낼 완료 이미지가 없습니다. 대상(이 이미지·★·전체)을 확인해 주세요.'); return; }
    // rule을 주면(후처리 탭의 낱장 저장) 내보내기 탭의 이름 규칙 대신 그 규칙을 씁니다. 대소문자를 그대로 두고 번호는 2자리입니다.
    const ex = rule ? { ...state.settings.export, rule, slug: false, digits: 2 } : state.settings.export;
    let handle = null;
    let taken = new Set();
    state.exporting = '준비하는 중…'; // 폴더 권한을 묻는 사이 다시 눌러도 두 번 저장하지 않게 먼저 표시합니다.
    try {
      if (mode === 'folder') {
        if (!canPickFolder()) { toast('이 브라우저는 폴더에 바로 저장하지 못합니다. Chrome이나 Edge를 쓰거나 ZIP으로 받아 주세요.'); return; }
        handle = state.folder || await pickFolder();
        if (!handle) return;
        if (!await ensureWritable(handle)) { toast(`"${handle.name}" 폴더에 쓸 권한이 없습니다. 다시 눌러 권한을 허용해 주세요.`, { kind: 'error' }); return; }
        state.folder = handle;
        if (!ex.overwrite) taken = await existingNames(handle);
      }
      setExporting('준비하는 중…');
      const zip = mode !== 'folder' && list.length > 1;
      const files = await buildExportFiles(list, {
        sourceOf: (r) => blobOf(r), recipe: state.settings.output, naming: ex, presetOf, taken, indexOf: exportIndex,
        withCsv: ex.promptsCsv && (mode === 'folder' || zip),
        onProgress: (d, t) => setExporting(`변환하는 중 ${d}/${t}`),
      });
      if (mode === 'folder') {
        setExporting('폴더에 쓰는 중…');
        await writeFiles(handle, files);
        toast(`"${handle.name}" 폴더에 ${files.length}개 파일을 저장했습니다.${ex.overwrite ? '' : ' 같은 이름이 있으면 _2를 붙였습니다.'}`);
      } else if (!zip) {
        downloadBlob(files[0].blob, files[0].name);
      } else {
        setExporting('ZIP으로 묶는 중…');
        downloadBlob(await zipBlob(files), `${renderName('{project}_{date}', { project: ex.project }, ex)}.zip`);
      }
    } catch (err) {
      toast(`내보내지 못했습니다. ${err?.message || ''} 다시 시도하고, 계속 안 되면 형식을 PNG로 바꾸거나 ZIP으로 받아 주세요.`.replace(/\s+/g, ' '), { kind: 'error' });
    } finally {
      setExporting('');
    }
  },

  async chooseFolder() {
    if (!canPickFolder()) { toast('이 브라우저는 폴더 연결을 지원하지 않습니다. Chrome이나 Edge를 써 주세요.'); return; }
    try {
      const h = await pickFolder();
      if (h) { state.folder = h; inspector(); toast(`"${h.name}" 폴더를 연결했습니다. 다음부터 버튼 하나로 저장합니다.`); }
    } catch (err) { toast(`폴더를 연결하지 못했습니다. ${err?.message || ''} 시스템 폴더나 다운로드 폴더 자체는 브라우저가 막을 수 있으니 그 안의 하위 폴더를 골라 주세요.`.replace(/\s+/g, ' '), { kind: 'error' }); }
  },

  async disconnectFolder() { await forgetFolder(); state.folder = null; inspector(); },

  /** 고른 이미지로 파비콘 세트를 ZIP으로 만듭니다. */
  async faviconSet(id) {
    const r = getResult(id);
    if (!r || r.status !== 'done' || state.exporting) return;
    state.exporting = '파비콘 세트를 만드는 중…';
    const f = state.settings.favicon;
    const ex = state.settings.export;
    setExporting('파비콘 세트를 만드는 중…');
    try {
      const files = await makeFaviconFiles(await blobOf(r), r.crop, {
        name: f.name || ex.project, themeColor: f.themeColor, appleBg: f.appleBg, padding: state.settings.output.padding,
      });
      downloadBlob(await zipBlob(files), `${renderName('favicon_{project}', { project: ex.project }, ex)}.zip`);
    } catch (err) {
      toast(`파비콘 세트를 만들지 못했습니다. ${err?.message || ''} 다시 시도하거나 다른 이미지로 만들어 주세요.`.replace(/\s+/g, ' '), { kind: 'error' });
    } finally {
      setExporting('');
    }
  },

  async copyPrompt(id) {
    const r = getResult(id);
    if (!r) return;
    try {
      await navigator.clipboard.writeText(r.finalPrompt);
      toast('최종 프롬프트를 복사했습니다.');
    } catch {
      toast('클립보드에 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인해 주세요.', { kind: 'error' });
    }
  },

  // ───── Flow 연계 (PRD F6) ─────
  /** 최종 프롬프트를 복사하고 Flow를 새 탭에서 엽니다. 격자에 "Flow 결과 기다리는 중" 카드를 만듭니다. */
  async sendToFlow() {
    const text = finalPrompt();
    if (!text) { toast('프롬프트를 먼저 써 주세요. 쓴 문장을 복사해 Flow에 붙여 넣습니다.', { kind: 'error' }); return; }
    let copied = true;
    try { await navigator.clipboard.writeText(text); } catch { copied = false; }
    const win = window.open(FLOW_URL, '_blank');
    if (win) win.opener = null;
    const r = makeResult(FLOW_OPT, { status: 'waiting', refId: null });
    showAllIfHidden();
    state.results = [r, ...state.results];
    state.currentId = r.id;
    db.putResult(r).catch(storageFailed);
    results.update();
    toolbar();
    inspector();
    const how = state.flowWatching
      ? `"${state.flowFolder.name}" 폴더에 내려받으면 자동으로 채웁니다.`
      : '내려받은 이미지를 격자에 끌어다 놓거나, Flow에서 이미지를 복사해 Ctrl+V로 붙여 넣으세요.';
    toast(`${copied ? '프롬프트를 복사했습니다. Flow 입력칸에 Ctrl+V로 붙여 넣으세요.' : '클립보드에 복사하지 못했습니다. 오른쪽 [프롬프트 복사]를 눌러 주세요.'} ${how}`);
    if (!win) {
      toast('브라우저가 새 탭 열기를 막았습니다. [Flow 열기]를 누르거나 주소창 옆의 팝업 차단을 풀어 주세요.', {
        kind: 'error', action: { label: 'Flow 열기', run: () => window.open(FLOW_URL, '_blank') },
      });
    }
  },

  /**
   * 이미지 파일을 가져옵니다(붙여 넣기, 끌어다 놓기, 파일 고르기, 폴더 감시).
   * 기다리는 Flow 카드가 있으면 차례로 채우고(targetId가 있으면 그 카드부터), 없으면 새 카드를 만듭니다.
   */
  async importFiles(files, { targetId = null, source = 'paste' } = {}) {
    const ok = [];
    let bad = 0;
    let big = 0;
    for (const f of [...files]) {
      const mime = importMime(f);
      if (!mime) bad++;
      else if (f.size > MAX_IMPORT_BYTES) big++;
      else ok.push({ f, mime });
    }
    let filled = 0;
    let added = 0;
    let lastId = null;
    for (const { f, mime } of ok) {
      let blob;
      try { blob = new Blob([await f.arrayBuffer()], { type: mime }); } catch { bad++; continue; }
      const { width, height } = await imageSize(blob);
      if (!width) { bad++; continue; } // 읽을 수 없는 그림
      // 여기부터 화면 반영까지 await가 없어 같은 카드를 두 번 채우지 않습니다.
      let r = takeWaiting(targetId, source);
      targetId = null;
      if (r) filled++;
      else {
        r = makeResult(source === 'watch' ? FLOW_OPT : IMPORT_OPT, {
          status: 'waiting', prompt: '', finalPrompt: '', presetId: '', aspect: '', removeBg: 'no', transparent: false, refId: null, name: baseName(f.name),
        });
        state.results = [r, ...state.results];
        added++;
      }
      const blobKey = r.id;
      urls.set(blobKey, URL.createObjectURL(blob));
      patchResult(r.id, { status: 'done', blobKey, mime, width, height, costUsd: 0, durationMs: 0, error: null });
      lastId = r.id;
      await db.putBlob(blobKey, blob).catch(storageFailed);
      if (!getResult(r.id)) db.deleteBlob(blobKey).catch(() => {}); // 저장 중에 삭제됨
    }
    if (lastId && getResult(lastId)) {
      showAllIfHidden();
      // 폴더 감시는 사용자가 다른 카드를 보는 중일 수 있어 선택을 바꾸지 않습니다([보기]로 이동).
      if (source !== 'watch') state.currentId = lastId;
      results.update();
      toolbar();
      inspector();
    }
    const parts = [];
    if (filled) parts.push(`기다리던 Flow 카드 ${filled}장을 채웠습니다.`);
    if (added) parts.push(`이미지 ${added}장을 가져왔습니다.`);
    const viewId = lastId;
    if (parts.length) {
      toast(parts.join(' '), source === 'watch' && viewId ? { action: { label: '보기', run: () => { if (getResult(viewId)) { actions.select(viewId); document.querySelector(`.card[data-id="${CSS.escape(viewId)}"]`)?.scrollIntoView({ block: 'nearest' }); } } } } : {});
    }
    if (bad || big) {
      const why = [bad && `${bad}개는 PNG·JPG·WebP 이미지가 아니어서`, big && `${big}개는 50MB가 넘어서`].filter(Boolean).join(', ');
      toast(`${why} 가져오지 않았습니다. PNG·JPG·WebP 이미지 파일로 다시 넣어 주세요.`, { kind: 'error' });
    }
  },

  /** 폴더 감시: 다운로드 폴더 안의 하위 폴더(예: 다운로드 > flow)를 연결합니다. */
  async connectFlowFolder() {
    if (!canPickFolder()) { toast('이 브라우저는 폴더 감시를 지원하지 않습니다. Chrome이나 Edge를 쓰거나, 끌어다 놓기·Ctrl+V로 가져와 주세요.'); return; }
    try {
      const handle = await pickFolder('flow');
      if (!handle) return;
      startFlowWatch(handle);
      toast(`"${handle.name}" 폴더를 지켜봅니다. 지금부터 이 폴더에 새로 생기는 이미지를 바로 가져옵니다.`);
    } catch (err) {
      toast(`폴더를 연결하지 못했습니다. ${err?.message || ''} 다운로드 폴더 자체는 브라우저가 막을 수 있으니 그 안에 flow 같은 하위 폴더를 만들어 골라 주세요.`.replace(/\s+/g, ' '), { kind: 'error' });
    }
  },

  /** 새로 고친 뒤에는 읽기 권한을 다시 물어야 합니다(사용자 동작 안에서). */
  async resumeFlowWatch() {
    const handle = state.flowFolder;
    if (!handle) { actions.connectFlowFolder(); return; }
    try {
      if (!await ensurePermission(handle, 'read')) { toast(`"${handle.name}" 폴더를 읽을 권한이 없어 감시를 시작하지 못했습니다. 다시 눌러 [허용]을 골라 주세요.`, { kind: 'error' }); return; }
    } catch (err) {
      toast(`폴더를 다시 열지 못했습니다. 폴더가 옮겨졌거나 지워졌을 수 있으니 설정에서 [폴더 바꾸기]로 다시 골라 주세요. ${err?.message || ''}`.trim(), { kind: 'error' });
      return;
    }
    startFlowWatch(handle);
  },

  stopFlowWatch() {
    flowWatcher?.stop();
    flowWatcher = null;
    state.flowWatching = false;
    refreshFlowUi();
  },

  async disconnectFlowFolder() {
    actions.stopFlowWatch();
    await forgetFolder('flow');
    state.flowFolder = null;
    refreshFlowUi();
  },

  // ───── 기준 이미지 (PRD F12) ─────
  setReference(id) {
    const r = id ? getResult(id) : null;
    if (id && r?.status !== 'done') return;
    state.refId = r ? r.id : null;
    results.update();
    inspector();
    prompt.sync();
    if (r) toast('기준 이미지로 정했습니다. 이제부터 만드는 이미지에 함께 보내 화풍을 맞춥니다. Gemini와 참조 이미지를 받는 OpenRouter 모델에만 적용되고, 다른 엔진은 프리셋 문구만 씁니다.');
  },

  setGroupBy(g) { state.groupBy = g; results.update(); toolbar(); },
  setCardSize(size) { state.cardSize = size; results.update(); toolbar(); },
  setEngineFilter(key) { state.engineFilter = key; results.update(); toolbar(); },
  setGridBg(bg) { state.gridBg = bg; results.update(); toolbar(); },
  toggleStarredOnly() { state.starredOnly = !state.starredOnly; results.update(); toolbar(); },

  async clearSession() {
    if (!state.results.length) return;
    const waiting = waitingBatches().length;
    const extra = waiting ? ` 처리 중인 Gemini 배치 ${waiting}장의 결과도 받지 않게 됩니다. 배치는 서버에서 계속 처리되어 청구되므로 예상 비용을 사용량에 넣습니다.` : '';
    if (!confirm(`결과 ${state.results.length}장을 모두 지웁니다. 내려받지 않은 이미지는 되살릴 수 없습니다.${extra} 계속할까요?`)) return;
    sessionGen++;
    chargeBatchEstimate(state.results.filter((r) => r.engine === 'gemini-batch' && r.status === 'running'));
    runner.cancelAll();
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
    clearPreviewCache();
    state.results = [];
    state.currentId = null;
    state.refId = null;
    refCache = { key: '', promise: null };
    state.jobId = null;
    state.pausedJobs.clear();
    await db.clearAll().catch(() => {});
    renderAll();
    toast('세션을 비웠습니다.');
  },

  checkBatches() { return checkBatches({ manual: true }); },

  openKeys(opts = {}) {
    return openKeyDialog(keyDialogOpts(opts)).finally(() => { header(); prompt.syncQueue(); scheduleBatchPoll(3_000); });
  },

  /** 설정 화면을 열고 해당 구역으로 이동합니다. */
  openSettings(sectionId) {
    actions.navigate('settings');
    if (sectionId) document.getElementById(sectionId)?.closest('section')?.scrollIntoView({ block: 'start' });
  },

  /** Gemini 키로 쓸 수 있는 이미지 모델 ID를 불러옵니다. */
  async listGeminiModels() {
    const have = await ensureKeys(['gemini']);
    if (!have?.has('gemini')) return null;
    try {
      return await adapters.gemini.listImageModels();
    } catch (err) {
      toast(err?.message || 'Gemini 모델 목록을 불러오지 못했습니다.', { kind: 'error' });
      return null;
    }
  },

  // ── 프리셋 관리 (PRD F5) ──
  async editPreset(id = null) {
    const isNew = !id;
    const base = isNew
      ? { id: newPresetId(state.presets), name: '', summary: '', aspect: state.aspect, removeBg: 'no', swatch: ['#D5D8DE', '#8A909C'], template: '{subject}' }
      : findPreset(id, state.presets);
    const res = await openPresetDialog({ preset: base, isNew, canDelete: state.presets.length > 1 });
    if (!res) return;
    if (res.action === 'delete') return actions.deletePreset(base.id);
    if (res.action === 'duplicate') return actions.duplicatePreset(base.id);
    const p = normalizePreset({ ...res.preset, id: base.id });
    if (!p) return;
    savePresets(isNew ? [...state.presets, p] : state.presets.map((x) => (x.id === p.id ? p : x)));
    if (isNew || state.presetId === p.id) actions.selectPreset(p.id);
    toast(isNew ? `프리셋 "${p.name}"을(를) 만들었습니다.` : `프리셋 "${p.name}"을(를) 저장했습니다.`);
  },

  duplicatePreset(id) {
    const src = findPreset(id, state.presets);
    const copyP = { ...src, id: newPresetId(state.presets), name: `${src.name} 복사본`.slice(0, 40) };
    const i = state.presets.findIndex((p) => p.id === id);
    const list = [...state.presets];
    list.splice(i + 1, 0, copyP);
    savePresets(list);
    actions.selectPreset(copyP.id);
    toast(`"${copyP.name}"을 만들었습니다.`);
  },

  deletePreset(id) {
    if (state.presets.length <= 1) return;
    const p = findPreset(id, state.presets);
    if (!confirm(`프리셋 "${p.name}"을(를) 지울까요? 기본 프리셋은 설정에서 "기본값으로 되돌리기"로 되살릴 수 있습니다.`)) return;
    savePresets(state.presets.filter((x) => x.id !== id));
    if (state.presetId === id) actions.selectPreset(state.presets[0].id);
  },

  movePreset(id, d) {
    const list = [...state.presets];
    const i = list.findIndex((p) => p.id === id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    savePresets(list);
  },

  resetPresets() {
    if (!confirm('프리셋을 기본 22종으로 되돌립니다. 직접 만든 프리셋은 지워집니다. 계속할까요?')) return;
    state.settings.presets = null;
    persistSettings();
    state.presets = DEFAULT_PRESETS;
    if (!state.presets.some((p) => p.id === state.presetId)) state.presetId = state.presets[0].id;
    renderAll();
  },

  // 설정
  updateSettings(mutator, { rerender = true } = {}) {
    mutator(state.settings);
    persistSettings();
    const valid = new Set(engineOptions().map((o) => o.key));
    for (const k of Object.keys(state.counts)) if (!valid.has(k)) delete state.counts[k];
    if (rerender) renderAll();
    else { header(); prompt.sync(); }
  },

  async refreshCatalog({ silent = false } = {}) {
    state.catalogLoading = true;
    state.catalogError = '';
    prompt.sync();
    if (state.view === 'settings') page();
    try {
      const c = await fetchCatalog();
      state.catalog = c;
      catalogMap = toCatalogMap(c);
      saveCatalog(c);
      if (!silent) toast(`OpenRouter 모델 목록을 불러왔습니다. 이미지 모델 ${c.models.length}개, 무료 ${c.free.length}개.`);
    } catch (err) {
      state.catalogError = err?.message || 'OpenRouter 모델 목록을 불러오지 못했습니다.';
      if (!silent) toast(`${state.catalogError} 인터넷 연결을 확인하고 다시 눌러 주세요.`, { kind: 'error' });
    } finally {
      state.catalogLoading = false;
      prompt.sync();
      if (state.view === 'settings') page();
    }
  },
};

function savePresets(list) {
  state.presets = list;
  state.settings.presets = list;
  persistSettings();
  presets();
  prompt.sync();
  if (state.view === 'settings') page();
}

/** 채울 Flow 대기 카드: 지정한 카드 → (붙여 넣기 등) 지금 고른 카드 → 가장 먼저 만든 카드 */
function takeWaiting(targetId, source) {
  const w = (r) => r?.status === 'waiting' && r.engine === 'flow';
  if (targetId && w(getResult(targetId))) return getResult(targetId);
  if (source !== 'watch' && w(getResult(state.currentId))) return getResult(state.currentId);
  return state.results.filter(w).sort((a, b) => a.createdAt - b.createdAt)[0] || null;
}

let flowWatcher = null;
let flowSeen = { handle: null, seen: null }; // 같은 폴더로 다시 시작할 때 이미 가져온 파일을 다시 가져오지 않게
function startFlowWatch(handle) {
  flowWatcher?.stop();
  state.flowFolder = handle;
  state.flowWatching = true;
  const same = flowSeen.handle === handle || (flowSeen.handle && flowSeen.handle.name === handle.name);
  flowWatcher = watchFolder(handle, {
    seen: same ? flowSeen.seen : null,
    onFiles: (files) => actions.importFiles(files, { source: 'watch' }),
    onError: (err) => {
      actions.stopFlowWatch();
      toast(`"${handle.name}" 폴더를 읽지 못해 감시를 멈췄습니다. ${err?.name === 'NotAllowedError' ? '읽기 권한이 사라졌습니다.' : '폴더가 옮겨졌거나 지워졌을 수 있습니다.'}`, {
        kind: 'error', action: { label: '다시 시작', run: () => actions.resumeFlowWatch() },
      });
    },
  });
  flowSeen = { handle, seen: flowWatcher.seen };
  refreshFlowUi();
}

/** 새 카드가 필터(★만 보기·엔진)에 가려 보이지 않으면 필터를 풉니다. */
function showAllIfHidden() {
  if (!state.starredOnly && !state.engineFilter) return;
  state.starredOnly = false;
  state.engineFilter = '';
  toast('새 카드가 보이도록 ★만 보기와 엔진 필터를 풀었습니다.');
}

function refreshFlowUi() {
  results.update();
  toolbar();
  prompt.sync();
  if (state.view === 'settings') page();
}

async function cancelBatch(name, { quiet = false } = {}) {
  try {
    if (!keys.hasKey('gemini')) {
      if (quiet) return;
      const have = await ensureKeys(['gemini']);
      if (!have?.has('gemini')) return;
    }
    await batchClient.cancel(name);
  } catch (err) {
    if (!quiet) toast(`배치 취소 요청이 실패했습니다. ${err?.message || ''} Google AI Studio에서 직접 취소해 주세요.`, { kind: 'error' });
    return;
  }
  // 취소해도 이미 끝난 항목은 청구되고 결과도 받을 수 있으므로, 상태를 한 번 더 확인해 정리합니다.
  for (const r of state.results.filter((x) => x.batchName === name && x.status === 'running')) patchResult(r.id, { retryNote: '취소 요청함 · 끝난 항목 확인 중' }, { save: false });
  setTimeout(() => checkBatches(), 3_000);
}

// ───────── 화면 ─────────
const $ = (sel) => document.querySelector(sel);
const appEl = $('#app');

const ctx = {
  state,
  actions,
  keys,
  preset,
  engineOptions,
  chipOptions,
  picks,
  finalPrompt,
  generateCheck,
  urlFor,
  blobOf,
  getResult,
  canPickFolder,
  exportIndex,
  refreshInspector: () => inspector(),
  transparentSupported: () => picks().some((o) => o.engine.startsWith('openrouter') && catalogMap.get(o.model)?.params?.includes('background')),
  jobStats,
  jobList,
  waitingBatches,
  catalogInfo: (id) => catalogMap.get(id),
  refSupported,
  isOutside,
};

function header() { const el = $('#app-header'); keepFocus(el, () => renderHeader(el, ctx)); }
function presets() { const el = $('#presets'); keepFocus(el, () => renderPresets(el, ctx)); }
let pointerDown = false;
let inspectorPending = false;
function inspector() {
  if (pointerDown) { inspectorPending = true; return; }
  const el = $('#inspector');
  keepFocus(el, () => renderInspector(el, ctx));
}
// 글자 칸을 고치고 바로 버튼을 누르면 change 때문에 다시 그려져 클릭이 사라집니다. 누르는 동안에는 미뤘다가 뗀 뒤에 그립니다.
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
const pointerReleased = () => {
  pointerDown = false;
  if (inspectorPending) { inspectorPending = false; setTimeout(inspector, 0); }
};
document.addEventListener('pointerup', pointerReleased, true);
document.addEventListener('pointercancel', pointerReleased, true);
window.addEventListener('blur', pointerReleased);
function page() { const el = $('#page'); keepFocus(el, () => renderPage(el, ctx)); }
const prompt = mountPrompt($('#prompt-card'), ctx);
const results = mountResults({ toolbarEl: $('#toolbar'), gridEl: $('#grid-wrap') }, ctx);

// 브라우저가 예전 index.html을 캐시하고 있어도 동작하도록 없으면 만듭니다.
const progressEl = $('#job-progress') || (() => {
  const el = document.createElement('div');
  el.className = 'job-progress';
  el.id = 'job-progress';
  el.hidden = true;
  el.setAttribute('role', 'progressbar');
  el.setAttribute('aria-label', '일괄 생성 진행률');
  el.append(document.createElement('span'));
  appEl.after(el);
  return el;
})();
function toolbar() {
  results.toolbar();
  // 일괄 생성 진행률(헤더 아래 4px 막대)
  const s = state.jobId ? jobStats(state.jobId) : null;
  const active = state.view === 'batch' && s && s.total > 0;
  progressEl.hidden = !active;
  if (active) {
    const pct = Math.round(((s.done + s.failed) / s.total) * 100);
    progressEl.firstElementChild.style.width = `${pct}%`;
    progressEl.setAttribute('aria-valuenow', String(pct));
    progressEl.dataset.paused = String(s.paused);
  }
}

function renderAll() {
  appEl.dataset.view = state.view;
  header();
  if (state.view === 'work' || state.view === 'batch') {
    presets();
    prompt.render();
    results.render();
    inspector();
    toolbar();
  } else {
    progressEl.hidden = true;
    page();
  }
}

// ───────── 시작 ─────────
async function restoreSession() {
  let saved = [];
  try { saved = await db.allResults(); } catch { storageFailed(); }
  // 복원 중에 이미 화면에 올라온(진행 중일 수 있는) 결과는 저장본보다 화면 쪽을 남깁니다.
  saved = saved.filter((x) => !state.results.some((r) => r.id === x.id));
  saved.sort((a, b) => b.createdAt - a.createdAt);
  let interrupted = 0;
  for (const r of saved) {
    // 제출된 Gemini 배치는 서버에서 계속 처리되므로 그대로 두고 다시 확인합니다.
    const serverSide = r.engine === 'gemini-batch' && r.status === 'running' && r.batchName;
    if (r.status === 'queued') {
      // 아직 보내지 않은 요청: "이어서 하기"로 다시 보냅니다.
      Object.assign(r, { status: 'failed', error: '새로 고침이나 탭 닫기로 중단되었습니다. 다시 시도해 주세요.', errorCode: 'interrupted', retryNote: '' });
      interrupted++;
      db.putResult(r).catch(() => {});
    } else if (r.status === 'running' && !serverSide) {
      const submitting = r.engine === 'gemini-batch';
      // 이미 보낸 요청: 처리돼 청구됐을 수 있어(배치 제출은 결과가 불확실) 자동으로 다시 보내지 않습니다.
      if (!submitting && !r.settled) recordResultUsage(r, null);
      Object.assign(r, {
        status: 'failed', retryNote: '', settled: true, submitting: false,
        errorCode: submitting ? 'batch-unknown' : 'interrupted-running',
        error: submitting
          ? '배치를 제출하는 중에 탭이 닫혀 제출 여부를 알 수 없습니다. Google AI Studio에서 배치 목록을 확인한 뒤 다시 시도해 주세요.'
          : '생성 중에 탭이 닫혀 중단되었습니다. 이미 처리됐을 수 있어 예상 사용량을 기록했습니다. 필요하면 다시 시도해 주세요.',
      });
      db.putResult(r).catch(() => {});
    }
    if (r.bgStatus) r.bgStatus = '';
    await ensureUrl(r);
    if (r.bgBlobKey && !urls.has(r.bgBlobKey)) Object.assign(r, { bgBlobKey: null, useBg: false });
  }
  // 복원 중에 새로 만든 결과가 있으면 지우지 않고 앞에 둡니다.
  state.results = [...state.results, ...saved];
  state.currentId = state.currentId || state.results[0]?.id || null;
  state.jobId = state.jobId || jobList()[0]?.id || null;
  if (interrupted) {
    toast(`탭을 닫거나 새로 고쳐서 중단된 작업이 ${interrupted}장 있습니다.`, {
      action: { label: '이어서 하기', run: () => actions.retryMany(state.results.filter((r) => r.errorCode === 'interrupted' && r.status === 'failed').map((r) => r.id)) },
    });
  }
  const waiting = waitingBatches().length;
  if (waiting) {
    toast(`결과를 기다리는 Gemini 배치가 ${waiting}장 있습니다. Gemini 키를 넣으면 결과를 받아옵니다.`, {
      action: { label: '키 넣고 확인', run: () => actions.checkBatches() },
    });
    scheduleBatchPoll(3_000);
  }
}

window.addEventListener('beforeunload', (e) => {
  // 서버에서 처리 중인 Gemini 배치는 닫아도 나중에 받아올 수 있으므로 묻지 않습니다.
  if (state.results.some((r) => r.status === 'queued' || (r.status === 'running' && !(r.engine === 'gemini-batch' && r.batchName)))) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('pnc-db-blocked', () => {
  toast('이 앱이 다른 탭에서 예전 버전으로 열려 있어 결과를 저장하지 못하고 기다리는 중입니다. 다른 탭을 닫으면 이어서 저장합니다.', { kind: 'error' });
});

keys.onKeysChange(() => { header(); scheduleBatchPoll(3_000); });

const onWorkView = () => (state.view === 'work' || state.view === 'batch') && !document.querySelector('dialog[open]');
const isTyping = (t) => Boolean(t?.closest?.('input, textarea, select, [contenteditable="true"]'));

// 단축키: Ctrl+Enter 생성(일괄 생성 화면에서는 시작), / 프롬프트 입력칸으로
document.addEventListener('keydown', (e) => {
  if (!onWorkView()) return;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    actions.generate();
  } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
    e.preventDefault();
    document.querySelector('#prompt-input, #list-input, #csv-input')?.focus();
  }
});

// 붙여 넣기(Ctrl+V): 클립보드의 그림을 가져옵니다. 글자 칸에 글자를 붙여 넣을 때는 그대로 둡니다.
document.addEventListener('paste', (e) => {
  if (!onWorkView()) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  if (isTyping(e.target) && [...e.clipboardData.types].includes('text/plain')) return;
  e.preventDefault();
  actions.importFiles(files, { source: 'paste' });
});

// 끌어다 놓기: 작업 화면 어디에 놓아도 가져옵니다. 기다리는 Flow 카드 위에 놓으면 그 카드를 채웁니다.
let dragDepth = 0;
const dragKind = (e) => {
  const t = [...(e.dataTransfer?.types || [])];
  return t.includes('Files') ? 'files' : t.includes('text/uri-list') ? 'link' : '';
};
const endDrag = () => { dragDepth = 0; delete appEl.dataset.drop; };
document.addEventListener('dragenter', (e) => {
  if (!onWorkView() || !dragKind(e)) return;
  dragDepth++;
  appEl.dataset.drop = 'true';
});
document.addEventListener('dragleave', () => {
  if (dragDepth && --dragDepth <= 0) endDrag();
});
document.addEventListener('dragend', endDrag);
document.addEventListener('dragover', (e) => {
  const kind = dragKind(e);
  // 파일은 어느 화면에서 놓아도 브라우저가 그 파일로 이동하지 않게 막습니다(이동하면 메모리의 키가 사라짐).
  if (kind === 'files' || (onWorkView() && kind)) {
    e.preventDefault();
    e.dataTransfer.dropEffect = onWorkView() ? 'copy' : 'none';
  }
});
document.addEventListener('drop', (e) => {
  const kind = dragKind(e);
  endDrag();
  if (!kind) return;
  if (!onWorkView()) {
    if (kind === 'files') {
      e.preventDefault();
      toast('이미지는 작업 화면이나 일괄 생성 화면에 놓아 주세요. 대화상자가 열려 있으면 먼저 닫아 주세요.');
    }
    return;
  }
  const files = [...(e.dataTransfer.files || [])];
  if (!files.length) {
    if (kind === 'link' && !isTyping(e.target)) {
      e.preventDefault();
      toast('다른 탭에서 끌어온 그림은 주소만 와서 가져오지 못합니다. Flow에서 이미지를 내려받아 그 파일을 끌어다 놓거나, 이미지를 복사해 Ctrl+V로 붙여 넣어 주세요.', { kind: 'error' });
    }
    return;
  }
  e.preventDefault();
  actions.importFiles(files, { targetId: e.target.closest?.('.card')?.dataset.id || null, source: 'drop' });
});

// 다른 탭(Flow)에 오래 있으면 브라우저가 감시 타이머를 늦춥니다. 돌아오는 즉시 한 번 확인합니다.
document.addEventListener('visibilitychange', () => { if (!document.hidden) flowWatcher?.check(); });
window.addEventListener('focus', () => flowWatcher?.check());

renderAll();
savedFolder().then((h) => { if (h && !state.folder) { state.folder = h; inspector(); } });
// Flow 폴더: 권한이 남아 있으면(브라우저의 "방문할 때마다 허용") 바로 감시를 다시 시작합니다.
savedFolder('flow').then(async (h) => {
  if (!h || state.flowFolder) return;
  const ok = await hasPermission(h, 'read');
  if (state.flowFolder) return; // 그사이 사용자가 폴더를 새로 골랐음
  if (ok) startFlowWatch(h);
  else { state.flowFolder = h; refreshFlowUi(); }
});
restoreSession().then(() => { results.render(); inspector(); toolbar(); prompt.syncQueue(); });
if (!catalogFresh(state.catalog)) actions.refreshCatalog({ silent: true });
