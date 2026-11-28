// 설정 기본값과 병합 (순수 함수, DOM 없음). 저장은 store.js가 합니다.
// API 키는 이 객체에 절대 넣지 않습니다(keys.js 메모리 전용).

import { normalizePresetList } from './presets.js';
import { defaultRecipe, normalizeRecipe } from './imageops.js';
import { DEFAULT_RULE } from './naming.js';

export const THEMES = Object.freeze(['gallery', 'cute', 'clean']);
export const DEFAULT_THEME = 'clean';
export const ASPECTS = Object.freeze(['1:1', '3:4', '4:3', '9:16', '16:9']);
export const SLOTS = Object.freeze({ quality: '고품질', balanced: '균형', budget: '저가' });

export const DEFAULT_OPENROUTER_MODELS = Object.freeze([
  { id: 'openai/gpt-image-2', label: 'GPT Image 2', slot: 'quality', unitCostUsd: 0.05, costIsEstimate: true, enabled: true },
  { id: 'bytedance-seed/seedream-5-0-flash', label: 'Seedream 5.0 Flash', slot: 'balanced', unitCostUsd: 0.018, costIsEstimate: false, enabled: true },
  { id: 'black-forest-labs/flux-3-image-klein', label: 'FLUX 3 Klein', slot: 'budget', unitCostUsd: 0.009, costIsEstimate: false, enabled: true },
]);

export const DEFAULT_GEMINI_MODELS = Object.freeze([
  { id: 'gemini-2.5-flash-image', label: 'Gemini 2.5 Flash', unitCostUsd: 0.039, enabled: true },
  { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', unitCostUsd: 0.0336, enabled: false },
  { id: 'gemini-3-pro-image', label: 'Nano Banana Pro', unitCostUsd: 0.134, enabled: false },
]);

// squareOnly: 너비·높이를 받지 않아 항상 정사각형으로 나오는 모델
export const DEFAULT_CLOUDFLARE_MODELS = Object.freeze([
  { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 schnell', neuronsPerImage: 58, squareOnly: true, enabled: true },
  { id: '@cf/black-forest-labs/flux-2-klein-4b', label: 'FLUX.2 klein 4B', neuronsPerImage: 104, squareOnly: false, enabled: false },
]);

/** Worker 주소: https만(내 컴퓨터 주소는 http 허용). 맞지 않으면 빈 문자열 */
export function normalizeWorkerUrl(v) {
  const t = String(v ?? '').trim();
  if (!t) return '';
  try {
    const u = new URL(t);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return '';
    if (u.username || u.password || u.search || u.hash) return '';
    return u.href.replace(/\/$/, '');
  } catch {
    return '';
  }
}

export function defaultSettings() {
  return {
    version: 2,
    theme: DEFAULT_THEME,
    engines: {
      openrouter: { models: DEFAULT_OPENROUTER_MODELS.map((m) => ({ ...m })) },
      gemini: { models: DEFAULT_GEMINI_MODELS.map((m) => ({ ...m })), batchDefault: false },
      cloudflare: { workerUrl: '', models: DEFAULT_CLOUDFLARE_MODELS.map((m) => ({ ...m })) },
    },
    budget: { openrouterMonthlyUsd: 3, geminiMonthlyUsd: 3 },
    presets: null, // null이면 기본 22종. 고치면 전체 목록을 저장
    defaults: { count: 1, aspect: '1:1', concurrency: { openrouter: 2, gemini: 2, cloudflare: 3 } },
    // 후처리·내보내기 (PRD F7~F10)
    bgQuality: 'normal',
    output: defaultRecipe(),
    export: { project: 'my-app', rule: DEFAULT_RULE, slug: true, digits: 3, overwrite: false, promptsCsv: true, target: 'current' },
    favicon: { name: '', themeColor: '#ffffff', appleBg: '#ffffff' },
  };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** 저장된 값을 기본값 위에 덮습니다. 배열(모델 목록)은 통째로 바꿉니다. */
function merge(base, over) {
  if (!isObj(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (isObj(base[k]) && isObj(v)) out[k] = merge(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

export function normalizeSettings(stored) {
  const s = merge(defaultSettings(), isObj(stored) ? stored : {});
  if (!THEMES.includes(s.theme)) s.theme = DEFAULT_THEME;
  if (!ASPECTS.includes(s.defaults.aspect)) s.defaults.aspect = '1:1';
  s.defaults.count = clampInt(s.defaults.count, 1, 4, 1);
  for (const k of ['openrouterMonthlyUsd', 'geminiMonthlyUsd']) {
    const n = Number(s.budget[k]);
    s.budget[k] = Number.isFinite(n) && n >= 0 ? n : 3;
  }
  const models = Array.isArray(s.engines.openrouter.models) ? s.engines.openrouter.models : [];
  s.engines.openrouter.models = models
    .filter((m) => m && typeof m.id === 'string' && m.id.trim())
    .map((m) => ({
      id: m.id.trim(),
      label: String(m.label || m.id).trim(),
      slot: SLOTS[m.slot] ? m.slot : 'balanced',
      unitCostUsd: Math.max(0, Number(m.unitCostUsd) || 0),
      costIsEstimate: Boolean(m.costIsEstimate),
      enabled: m.enabled !== false,
    }));
  const list = (v) => (Array.isArray(v) ? v : []).filter((m) => m && typeof m.id === 'string' && m.id.trim());
  s.engines.gemini.models = list(s.engines.gemini.models).map((m) => ({
    id: m.id.trim().replace(/^models\//, ''),
    label: String(m.label || m.id).trim(),
    unitCostUsd: Math.max(0, Number(m.unitCostUsd) || 0),
    enabled: m.enabled !== false,
  }));
  s.engines.cloudflare.workerUrl = normalizeWorkerUrl(s.engines.cloudflare.workerUrl);
  s.engines.cloudflare.models = list(s.engines.cloudflare.models).map((m) => ({
    id: m.id.trim(),
    label: String(m.label || m.id).trim(),
    neuronsPerImage: Math.max(0, Math.round(Number(m.neuronsPerImage) || 0)),
    squareOnly: m.squareOnly === undefined ? /flux-1-schnell/.test(m.id) : Boolean(m.squareOnly),
    enabled: m.enabled !== false,
  }));
  s.presets = normalizePresetList(s.presets);
  for (const k of ['openrouter', 'gemini', 'cloudflare']) {
    s.defaults.concurrency[k] = clampInt(s.defaults.concurrency[k], 1, 4, k === 'cloudflare' ? 3 : 2);
  }
  if (!['fast', 'normal', 'precise'].includes(s.bgQuality)) s.bgQuality = 'normal';
  s.output = normalizeRecipe(s.output);
  if (!isObj(s.export)) s.export = defaultSettings().export;
  if (!isObj(s.favicon)) s.favicon = defaultSettings().favicon;
  const ex = s.export;
  ex.project = String(ex.project ?? '').slice(0, 60);
  ex.rule = String(ex.rule || '').trim().slice(0, 120) || DEFAULT_RULE;
  ex.slug = ex.slug !== false;
  ex.digits = clampInt(ex.digits, 1, 6, 3);
  ex.overwrite = Boolean(ex.overwrite);
  ex.promptsCsv = ex.promptsCsv !== false;
  if (!['current', 'starred', 'all'].includes(ex.target)) ex.target = 'current';
  const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v)) ? String(v) : '#ffffff');
  s.favicon = { name: String(s.favicon.name ?? '').slice(0, 60), themeColor: hex(s.favicon.themeColor), appleBg: hex(s.favicon.appleBg) };
  return s;
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
