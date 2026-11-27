// 앱 진입점: 상태, 동작, 화면 갱신을 묶습니다.

import * as keys from './keys.js';
import { applyTheme, loadTheme } from './theme.js';
import { loadSettings, saveSettings, loadUsage, saveUsage, loadCatalog, saveCatalog, catalogFresh, db } from './store.js';
import { addUsage, estimatePicks, checkBudget, reservedOf, orFreeToday, fmtUsd, OR_FREE_DAILY_LIMIT } from './cost.js';
import { createLimiter, withRetry } from './queue.js';
import { createOpenRouterAdapter, fetchCatalog } from './engines/openrouter.js';
import { createGeminiAdapter } from './engines/gemini.js';
import { DEFAULT_PRESETS, composePrompt, findPreset } from './presets.js';
import { renderHeader } from './ui/header.js';
import { renderPresets } from './ui/presets.js';
import { mountPrompt } from './ui/prompt.js';
import { mountResults } from './ui/results.js';
import { renderInspector } from './ui/inspector.js';
import { renderPage } from './ui/pages.js';
import { openKeyDialog } from './ui/key-dialog.js';
import { keepFocus } from './dom.js';
import { openLightbox } from './ui/lightbox.js';
import { toast } from './ui/toast.js';

// ───────── 상태 ─────────
const settings0 = loadSettings();
settings0.theme = applyTheme(loadTheme());

const state = {
  view: 'work',
  settings: settings0,
  usage: loadUsage(),
  catalog: loadCatalog(),
  catalogLoading: false,
  catalogError: '',
  presets: DEFAULT_PRESETS,
  presetId: DEFAULT_PRESETS[0].id,
  presetQuery: '',
  prompt: '',
  finalOverride: null,
  showFinal: false,
  aspect: DEFAULT_PRESETS[0].aspect,
  counts: {},
  results: [],
  currentId: null,
  starredOnly: false,
  groupBy: 'engine',
  gridBg: 'checker',
};

// 기본 선택: 저가 모델 1장
{
  const budget = state.settings.engines.openrouter.models.find((m) => m.enabled && m.slot === 'budget')
    || state.settings.engines.openrouter.models.find((m) => m.enabled);
  if (budget) state.counts[`openrouter:${budget.id}`] = state.settings.defaults.count;
}

let generating = false;
let lastStartAt = 0;
const urls = new Map(); // blobKey -> objectURL (화면 전용)
const controllers = new Map(); // resultId -> AbortController

const adapters = {
  openrouter: createOpenRouterAdapter({ getKey: keys.getKey, getCatalog: () => catalogMap }),
  gemini: createGeminiAdapter({ getKey: keys.getKey }),
};
let catalogMap = toCatalogMap(state.catalog);
// 무료·유료 OpenRouter는 같은 계정이므로 동시 처리 수를 함께 셉니다.
const limiter = createLimiter((engine) => state.settings.defaults.concurrency[engine] || 2);
const limiterKey = (engine) => (engine === 'openrouter-free' ? 'openrouter' : engine);

function toCatalogMap(c) {
  return new Map((c?.models || []).map((m) => [m.id, m]));
}

// ───────── 파생 값 ─────────
export function preset() {
  return findPreset(state.presetId);
}

function freeModelName(id) {
  const m = catalogMap.get(id);
  const name = (m?.name || id).replace(/\s*\(free\)\s*$/i, '');
  return name.includes(':') ? name.split(':').slice(1).join(':').trim() : name;
}

/** 엔진 칩 목록 */
function engineOptions() {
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
  return opts;
}

function picks() {
  return engineOptions().filter((o) => !o.disabled && (state.counts[o.key] || 0) > 0)
    .map((o) => ({ ...o, count: state.counts[o.key] }));
}

function finalPrompt() {
  if (state.finalOverride !== null) return state.finalOverride.trim();
  return composePrompt(preset(), state.prompt);
}

function generateCheck() {
  const p = picks();
  const estimate = estimatePicks(p);
  if (!finalPrompt()) return { ok: false, reason: '', estimate, picks: p, empty: true };
  if (!p.length) return { ok: false, reason: '엔진을 하나 이상 골라 주세요.', estimate, picks: p };
  const b = budgetFor(estimate);
  return { ...b, estimate, picks: p };
}

/** 진행 중인 요청의 예상분까지 넣어 예산을 확인합니다. */
function budgetFor(estimate) {
  return checkBudget({ usage: state.usage, settings: state.settings, estimate, reserved: reservedOf(state.results) });
}

function urlFor(r) {
  if (!r?.blobKey) return '';
  return urls.get(r.blobKey) || '';
}

async function ensureUrl(r) {
  if (!r.blobKey || urls.has(r.blobKey)) return;
  const blob = await db.getBlob(r.blobKey).catch(() => null);
  if (blob) urls.set(r.blobKey, URL.createObjectURL(blob));
}

// ───────── 저장 ─────────
function persistSettings() {
  saveSettings(state.settings);
}

function recordUsage(entry) {
  state.usage = addUsage(state.usage, entry);
  saveUsage(state.usage);
  header();
}

// ───────── 결과 ─────────
let seq = 0;
function newId() {
  return `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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
  results.update();
  toolbar();
  if (state.currentId === id) inspector();
  return r;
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
    prompt: state.prompt.trim(),
    finalPrompt: finalPrompt(),
    presetId: state.presetId,
    engine: opt.engine,
    provider: opt.provider,
    model: opt.model,
    modelLabel: opt.label,
    unitCostUsd: opt.unitCostUsd || 0,
    aspect: state.aspect,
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
    v: 0,
    ...extra,
  };
}

function imageSize(blob) {
  return createImageBitmap(blob).then((b) => { const s = { width: b.width, height: b.height }; b.close?.(); return s; }).catch(() => ({ width: 0, height: 0 }));
}

/** 결과 하나의 사용량을 기록하고, 기록한 금액을 돌려줍니다. costUsd가 null이면 장당 예상값을 씁니다. */
function recordResultUsage(r0, costUsd) {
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
  recordUsage({ engine: 'openrouter', usd });
  return usd;
}

async function runResult(id) {
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  // 같은 결과를 다시 시도하면 새 컨트롤러가 생깁니다. 지울 때는 자기 것일 때만 지웁니다.
  const release = () => { if (controllers.get(id) === ctrl) controllers.delete(id); };
  const r0 = getResult(id);
  if (!r0) { release(); return; }
  const adapter = adapters.openrouter;
  await limiter(limiterKey(r0.engine), async () => {
    // 취소됐거나, 지워졌거나, 다른 실행이 이 결과를 맡았으면 시작하지 않습니다.
    if (ctrl.signal.aborted || controllers.get(id) !== ctrl || getResult(id)?.status !== 'queued') { release(); return; }
    const started = Date.now();
    patchResult(id, { status: 'running', startedAt: started, retryNote: '', error: null });
    try {
      const out = await withRetry(
        () => adapter.generate({ model: r0.model, prompt: r0.finalPrompt, aspect: r0.aspect }, ctrl.signal),
        { signal: ctrl.signal, onRetry: (n, err, ms) => patchResult(id, { retryNote: `${err.message} (${n}/3번째 재시도, ${ms / 1000}초 뒤)` }, { save: false }) },
      );
      // 생성이 끝났으면 결과를 지웠더라도 사용량은 기록합니다.
      const costUsd = recordResultUsage(r0, out.costUsd);
      const costIsEstimate = r0.engine !== 'openrouter-free' && out.costUsd == null;
      if (!getResult(id)) return;
      const blobKey = id;
      await db.putBlob(blobKey, out.blob).catch(storageFailed);
      if (!getResult(id)) { db.deleteBlob(blobKey).catch(() => {}); return; } // 저장 중에 삭제됨
      urls.set(blobKey, URL.createObjectURL(out.blob));
      const { width, height } = await imageSize(out.blob);
      patchResult(id, { status: 'done', blobKey, mime: out.mime, width, height, costUsd, costIsEstimate, durationMs: Date.now() - started, retryNote: '' });
    } catch (err) {
      // 생성이 끝난 뒤 실패(받기 실패·시간 초과 등)는 비용이 나갔을 수 있어 사용량에 넣습니다.
      if (err?.charged) recordResultUsage(r0, err.chargedUsd);
      if (!getResult(id)) return;
      const aborted = err?.code === 'aborted' && !err?.charged;
      patchResult(id, {
        status: 'failed',
        error: aborted ? '생성을 취소했습니다.' : (err?.message || '알 수 없는 오류가 났습니다. 다시 시도해 주세요.'),
        errorCode: err?.code || '',
        durationMs: Date.now() - started,
        retryNote: '',
      });
      if (err?.code === 'bad-key') keyProblem(err.message);
    } finally {
      release();
    }
  });
}

let keyProblemShown = false;
function keyProblem(message) {
  if (keyProblemShown) return;
  keyProblemShown = true;
  toast(message, { kind: 'error', action: { label: '키 다시 넣기', run: () => { keyProblemShown = false; actions.openKeys({ focus: 'openrouter' }); } } });
}

async function ensureKeys(needOpenRouter) {
  if (!needOpenRouter || keys.hasKey('openrouter')) return true;
  const ok = await openKeyDialog({
    adapters,
    focus: 'openrouter',
    reason: 'OpenRouter 엔진으로 생성하려면 키가 필요합니다.',
  });
  header();
  return ok && keys.hasKey('openrouter');
}

function startCreated(list) {
  lastStartAt = Date.now();
  const created = [];
  for (const p of list) for (let i = 0; i < p.count; i++) created.push(makeResult(p));
  if (!created.length) return;
  state.results = [...created, ...state.results];
  state.currentId = created[0].id;
  for (const r of created) db.putResult(r).catch(storageFailed);
  results.update();
  toolbar();
  inspector();
  for (const r of created) runResult(r.id);
}

// ───────── 동작 ─────────
const actions = {
  navigate(view) {
    state.view = view;
    renderAll();
  },

  setTheme(theme) {
    state.settings.theme = applyTheme(theme);
    persistSettings();
    renderAll();
  },

  selectPreset(id) {
    const p = findPreset(id);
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

  async generate() {
    // 키 입력을 기다리는 동안이나 방금(0.8초 안) 시작했으면 무시합니다(실수로 두 번 눌러 같은 작업이 두 번 나가지 않게).
    if (generating || Date.now() - lastStartAt < 800) return;
    generating = true;
    try {
      const chk0 = generateCheck();
      if (!chk0.ok) { if (chk0.reason) toast(chk0.reason, { kind: 'error' }); return; }
      if (!(await ensureKeys(true))) return;
      // 키 입력을 기다리는 동안 상태가 바뀌었을 수 있어 다시 확인합니다.
      const chk = generateCheck();
      if (!chk.ok) { if (chk.reason) toast(chk.reason, { kind: 'error' }); return; }
      startCreated(chk.picks);
    } finally {
      generating = false;
    }
  },

  async retry(id) {
    const r = getResult(id);
    if (!r || r.status !== 'failed') return;
    const est = estimatePicks([{ engine: r.engine, unitCostUsd: r.unitCostUsd, count: 1 }]);
    const b = budgetFor(est);
    if (!b.ok) { toast(b.reason, { kind: 'error' }); return; }
    if (!(await ensureKeys(true))) return;
    const b2 = budgetFor(est);
    if (!b2.ok) { toast(b2.reason, { kind: 'error' }); return; }
    if (getResult(id)?.status !== 'failed') return;
    patchResult(id, { status: 'queued', error: null, errorCode: '', retryNote: '' });
    runResult(id);
  },

  /** 같은 프롬프트로 다른 엔진(모델)에서 새로 만듭니다. */
  async regenerateWith(id, optKey) {
    const r = getResult(id);
    const opt = engineOptions().find((o) => o.key === optKey && !o.disabled);
    if (!r || !opt) return;
    const est = estimatePicks([{ ...opt, count: 1 }]);
    const b = budgetFor(est);
    if (!b.ok) { toast(b.reason, { kind: 'error' }); return; }
    if (!(await ensureKeys(true))) return;
    const b2 = budgetFor(est);
    if (!b2.ok) { toast(b2.reason, { kind: 'error' }); return; }
    const n = makeResult(opt, { prompt: r.prompt, finalPrompt: r.finalPrompt, presetId: r.presetId, aspect: r.aspect });
    const idx = state.results.findIndex((x) => x.id === id);
    state.results.splice(idx + 1, 0, n);
    state.currentId = n.id;
    db.putResult(n).catch(storageFailed);
    results.update();
    toolbar();
    inspector();
    runResult(n.id);
  },

  regenerate(id) {
    const r = getResult(id);
    if (!r) return;
    const opt = engineOptions().find((o) => o.engine === r.engine && o.model === r.model);
    if (!opt) { toast('이 모델은 지금 목록에 없습니다. 설정에서 다시 켜거나 다른 엔진을 골라 주세요.', { kind: 'error' }); return; }
    actions.regenerateWith(id, opt.key);
  },

  cancel(id) {
    const r = getResult(id);
    controllers.get(id)?.abort();
    // 아직 차례를 기다리던 작업은 바로 '취소됨'으로 바꿉니다(시작 전이라 비용 없음).
    if (r?.status === 'queued') patchResult(id, { status: 'failed', error: '생성을 취소했습니다.', errorCode: 'aborted' });
  },

  remove(id) {
    const r = getResult(id);
    if (!r) return;
    controllers.get(id)?.abort();
    state.results = state.results.filter((x) => x.id !== id);
    db.deleteResult(id).catch(() => {});
    if (r.blobKey) {
      db.deleteBlob(r.blobKey).catch(() => {});
      const u = urls.get(r.blobKey);
      if (u) URL.revokeObjectURL(u);
      urls.delete(r.blobKey);
    }
    if (state.currentId === id) state.currentId = state.results[0]?.id || null;
    results.update();
    toolbar();
    inspector();
  },

  toggleStar(id) {
    const r = getResult(id);
    if (r) patchResult(id, { starred: !r.starred });
    toolbar();
  },

  select(id) {
    if (state.currentId === id) return;
    state.currentId = id;
    results.update();
    inspector();
  },

  zoom(id) {
    const r = getResult(id);
    if (!r || r.status !== 'done') return;
    openLightbox({ items: [r], urlFor, bg: state.gridBg });
  },

  compareStarred() {
    const list = state.results.filter((r) => r.starred && r.status === 'done').slice(0, 4);
    if (list.length < 2) { toast('★ 표시한 완료 이미지가 2장 이상 있어야 나란히 볼 수 있습니다.'); return; }
    openLightbox({ items: list, urlFor, bg: state.gridBg });
  },

  download(id) {
    const r = getResult(id);
    const url = urlFor(r);
    if (!url) return;
    const ext = (r.mime.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const idx = state.results.filter((x) => x.status === 'done').reverse().findIndex((x) => x.id === id) + 1;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${r.presetId}_${String(idx).padStart(3, '0')}.${ext}`;
    a.click();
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

  setGroupBy(g) { state.groupBy = g; results.update(); toolbar(); },
  setGridBg(bg) { state.gridBg = bg; results.update(); toolbar(); },
  toggleStarredOnly() { state.starredOnly = !state.starredOnly; results.update(); toolbar(); },

  async clearSession() {
    if (!state.results.length) return;
    if (!confirm(`결과 ${state.results.length}장을 모두 지웁니다. 내려받지 않은 이미지는 되살릴 수 없습니다. 계속할까요?`)) return;
    for (const c of controllers.values()) c.abort();
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
    state.results = [];
    state.currentId = null;
    await db.clearAll().catch(() => {});
    renderAll();
    toast('세션을 비웠습니다.');
  },

  openKeys(opts = {}) {
    return openKeyDialog({ adapters, ...opts }).finally(header);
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

// ───────── 화면 ─────────
const $ = (sel) => document.querySelector(sel);
const appEl = $('#app');

const ctx = {
  state,
  actions,
  keys,
  preset,
  engineOptions,
  picks,
  finalPrompt,
  generateCheck,
  urlFor,
  getResult,
  catalogInfo: (id) => catalogMap.get(id),
};

function header() { const el = $('#app-header'); keepFocus(el, () => renderHeader(el, ctx)); }
function presets() { const el = $('#presets'); keepFocus(el, () => renderPresets(el, ctx)); }
function inspector() { const el = $('#inspector'); keepFocus(el, () => renderInspector(el, ctx)); }
function page() { const el = $('#page'); keepFocus(el, () => renderPage(el, ctx)); }
const prompt = mountPrompt($('#prompt-card'), ctx);
const results = mountResults({ toolbarEl: $('#toolbar'), gridEl: $('#grid-wrap') }, ctx);
function toolbar() { results.toolbar(); }

function renderAll() {
  appEl.dataset.view = state.view;
  header();
  if (state.view === 'work') {
    presets();
    prompt.render();
    results.render();
    inspector();
  } else {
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
  for (const r of saved) {
    if (r.status === 'queued' || r.status === 'running') {
      r.status = 'failed';
      r.error = '새로 고침이나 탭 닫기로 중단되었습니다. 다시 시도해 주세요.';
      r.retryNote = '';
      db.putResult(r).catch(() => {});
    }
    await ensureUrl(r);
  }
  // 복원 중에 새로 만든 결과가 있으면 지우지 않고 앞에 둡니다.
  state.results = [...state.results, ...saved];
  state.currentId = state.currentId || state.results[0]?.id || null;
}

window.addEventListener('beforeunload', (e) => {
  if (state.results.some((r) => r.status === 'running' || r.status === 'queued')) {
    e.preventDefault();
    e.returnValue = '';
  }
});

keys.onKeysChange(header);

// 단축키: Ctrl+Enter 생성
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && state.view === 'work' && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    actions.generate();
  }
});

renderAll();
restoreSession().then(() => { results.render(); inspector(); toolbar(); });
if (!catalogFresh(state.catalog)) actions.refreshCatalog({ silent: true });
