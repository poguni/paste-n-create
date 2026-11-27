// API 키 메모리 보관 전용 모듈 (PRD F0, 8.1)
// - 키는 이 모듈의 변수에만 있습니다. localStorage·sessionStorage·IndexedDB·쿠키·URL에 넣지 않습니다.
// - 다른 모듈은 getKey(engine)로만 받아 요청 헤더에 넣습니다.
// - 새로 고치거나 탭을 닫으면 사라집니다.

export const KEY_ENGINES = Object.freeze(['openrouter', 'gemini', 'cloudflare']);

export const KEY_LABELS = Object.freeze({
  openrouter: 'OpenRouter',
  gemini: 'Gemini',
  cloudflare: 'Cloudflare Worker 토큰',
});

const keys = new Map();
const listeners = new Set();

function assertEngine(engine) {
  if (!KEY_ENGINES.includes(engine)) throw new Error(`알 수 없는 키 종류: ${engine}`);
}

function emit() {
  for (const fn of listeners) fn();
}

export function setKey(engine, value) {
  assertEngine(engine);
  const v = String(value ?? '').trim();
  if (v) keys.set(engine, v);
  else keys.delete(engine);
  emit();
}

export function getKey(engine) {
  assertEngine(engine);
  return keys.get(engine) ?? null;
}

export function hasKey(engine) {
  return keys.has(engine);
}

export function clearKey(engine) {
  assertEngine(engine);
  keys.delete(engine);
  emit();
}

export function clearAllKeys() {
  keys.clear();
  emit();
}

export function keyCount() {
  return keys.size;
}

/** 화면 표시용으로 앞뒤 몇 글자만 남깁니다. 예: sk-or-…f3a */
export function maskKey(engine) {
  const v = keys.get(engine);
  if (!v) return '';
  if (v.length <= 10) return `…${v.slice(-2)}`;
  return `${v.slice(0, 6)}…${v.slice(-3)}`;
}

export function onKeysChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
