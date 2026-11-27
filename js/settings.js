// 설정 기본값과 병합 (순수 함수, DOM 없음). 저장은 store.js가 합니다.
// API 키는 이 객체에 절대 넣지 않습니다(keys.js 메모리 전용).

export const THEMES = Object.freeze(['gallery', 'cute', 'clean']);
export const DEFAULT_THEME = 'clean';
export const ASPECTS = Object.freeze(['1:1', '3:4', '4:3', '9:16', '16:9']);
export const SLOTS = Object.freeze({ quality: '고품질', balanced: '균형', budget: '저가' });

export const DEFAULT_OPENROUTER_MODELS = Object.freeze([
  { id: 'openai/gpt-image-2', label: 'GPT Image 2', slot: 'quality', unitCostUsd: 0.05, costIsEstimate: true, enabled: true },
  { id: 'bytedance-seed/seedream-5-0-flash', label: 'Seedream 5.0 Flash', slot: 'balanced', unitCostUsd: 0.018, costIsEstimate: false, enabled: true },
  { id: 'black-forest-labs/flux-3-image-klein', label: 'FLUX 3 Klein', slot: 'budget', unitCostUsd: 0.009, costIsEstimate: false, enabled: true },
]);

export function defaultSettings() {
  return {
    version: 2,
    theme: DEFAULT_THEME,
    engines: {
      openrouter: { models: DEFAULT_OPENROUTER_MODELS.map((m) => ({ ...m })) },
      gemini: {
        models: [
          { id: 'gemini-2.5-flash-image', label: 'Gemini 2.5 Flash Image', unitCostUsd: 0.039, enabled: true },
          { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', unitCostUsd: 0.0336, enabled: false },
          { id: 'gemini-3-pro-image', label: 'Nano Banana Pro', unitCostUsd: 0.134, enabled: false },
        ],
        batchDefault: false,
      },
      cloudflare: {
        workerUrl: '',
        models: [
          { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 schnell', neuronsPerImage: 58, enabled: true },
          { id: '@cf/black-forest-labs/flux-2-klein-4b', label: 'FLUX.2 klein 4B', neuronsPerImage: 104, enabled: false },
        ],
      },
    },
    budget: { openrouterMonthlyUsd: 3, geminiMonthlyUsd: 3 },
    defaults: { count: 1, aspect: '1:1', concurrency: { openrouter: 2, gemini: 2, cloudflare: 3 } },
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
  return s;
}

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
