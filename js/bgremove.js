// 배경 제거 요청 (PRD F7). Web Worker 하나에 한 장씩 차례로 보냅니다.

export const BG_QUALITY = Object.freeze({
  fast: { model: 'isnet_quint8', label: '빠름', mb: 44 },
  normal: { model: 'isnet_fp16', label: '보통', mb: 88 },
  precise: { model: 'isnet', label: '정밀', mb: 176 },
});

let worker = null;
let seq = 0;
const pending = new Map(); // id -> { resolve, reject, onProgress }
let chain = Promise.resolve();
const STALL_MS = 5 * 60_000; // 이 시간 동안 아무 소식이 없으면 멈춘 것으로 봅니다.

function failAll(message) {
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
  worker?.terminate();
  worker = null;
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./bgremove-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, type } = e.data || {};
    const p = pending.get(id);
    if (!p) return;
    if (type === 'progress') { p.onProgress?.(e.data); return; }
    pending.delete(id);
    if (type === 'done') p.resolve(e.data.blob);
    else p.reject(new Error(e.data.message || '배경 제거에 실패했습니다.'));
  };
  worker.onerror = (e) => { e.preventDefault?.(); failAll('배경 제거 기능을 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'); };
  return worker;
}

/**
 * @param {Blob} blob
 * @param {{ quality?: keyof BG_QUALITY, onProgress?: (p:{key,current,total}) => void }} opts
 * @returns {Promise<Blob>} 투명 배경 PNG
 */
export function removeBackground(blob, { quality = 'normal', onProgress } = {}) {
  const model = (BG_QUALITY[quality] || BG_QUALITY.normal).model;
  const job = () => new Promise((resolve, reject) => {
    const id = ++seq;
    let timer = 0;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => failAll('배경 제거가 오래 응답하지 않아 멈췄습니다. 메모리가 부족할 수 있으니 "빠름"으로 바꾸거나 다시 시도해 주세요.'), STALL_MS); };
    const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
    pending.set(id, { resolve: done(resolve), reject: done(reject), onProgress: (p) => { arm(); onProgress?.(p); } });
    arm();
    try { getWorker().postMessage({ id, blob, model }); } catch (err) { pending.delete(id); clearTimeout(timer); reject(err); }
  });
  const p = chain.then(job, job);
  chain = p.catch(() => {});
  return p;
}

/** 진행 상황을 쉬운 말로 바꿉니다. */
export function progressText({ key = '', current = 0, total = 0 }, quality = 'normal') {
  if (key.startsWith('fetch:')) {
    const pct = total ? Math.min(100, Math.round((current / total) * 100)) : 0;
    const what = key.includes('/models/') ? `AI 모델(약 ${(BG_QUALITY[quality] || BG_QUALITY.normal).mb}MB)` : '실행 파일';
    return `${what} 내려받는 중 ${pct}% · 처음 한 번만 내려받습니다`;
  }
  if (key.startsWith('compute:')) return '배경을 지우는 중…';
  return '준비하는 중…';
}
