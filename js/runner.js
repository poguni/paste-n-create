// 즉시 모드 작업 실행기 (PRD F4, 7.6): 엔진별 동시 처리, 일시 정지·재개, 취소, 재시도(2→4→8초), 요청 간격.
// 화면·저장과 떨어진 순수 로직이라 가짜 어댑터로 테스트합니다(tests/runner.test.js).

import { withRetry, RETRY_DELAYS_MS } from './queue.js';

const LATER = Symbol('later');

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('aborted'));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
});

/**
 * @param {object} deps
 * @param {(key, task) => Promise} deps.limiter  createLimiter 결과
 * @param {(engine) => string} deps.limiterKey  같은 계정을 쓰는 엔진은 같은 키
 * @param {(engine) => { generate(job, signal) }} deps.adapterFor
 * @param {(id) => object|undefined} deps.getResult  최신 결과(지워졌으면 undefined)
 * @param {(jobId) => boolean} [deps.isPaused]
 * @param {(engine) => number} [deps.minIntervalMs]  같은 limiterKey의 요청 시작 간격(무료 모델 분당 20회 등)
 * @param {(r) => Promise<{mime, data}|null>} [deps.getReference]  기준 이미지(base64)
 * @param {{ delays?: number[], sleep?: Function }} [deps.retry]
 */
export function createRunner({ limiter, limiterKey, adapterFor, getResult, isPaused = () => false, minIntervalMs = () => 0, getReference = () => null, retry = {} }) {
  const controllers = new Map(); // resultId -> AbortController
  const lastStart = new Map(); // limiterKey -> 마지막 시작 시각
  const waiters = new Set();
  const sleep = retry.sleep || defaultSleep;

  /** 일시 정지가 풀리거나 취소될 때까지 기다립니다. */
  async function waitWhilePaused(jobId, signal) {
    while (jobId && isPaused(jobId) && !signal.aborted) {
      await new Promise((resolve) => {
        waiters.add(resolve);
        signal.addEventListener('abort', resolve, { once: true });
      });
    }
  }

  /** 일시 정지를 풀었을 때 기다리던 작업을 깨웁니다. */
  function wake() {
    for (const w of [...waiters]) w();
    waiters.clear();
  }

  /**
   * 결과 하나를 실행합니다. 상태가 'queued'인 결과만 시작합니다.
   * hooks.onStart(started)는 실제로 요청을 보내기 직전에, hooks.onRetry(n, err, ms)는 재시도 전에 부릅니다.
   * @returns {Promise<{kind:'done', out, started, r0} | {kind:'failed', err, started, r0} | {kind:'skipped'}>}
   */
  async function run(id, hooks = {}) {
    const ctrl = new AbortController();
    controllers.set(id, ctrl);
    const { signal } = ctrl;
    // 같은 결과를 다시 시도하면 새 컨트롤러가 생깁니다. 자기 것일 때만 맡습니다.
    const owned = () => !signal.aborted && controllers.get(id) === ctrl && getResult(id)?.status === 'queued';
    try {
      for (;;) {
        const r0 = getResult(id);
        if (!r0) return { kind: 'skipped' };
        await waitWhilePaused(r0.jobId, signal);
        if (!owned()) return { kind: 'skipped' };
        const key = limiterKey(r0.engine);
        const res = await limiter(key, async () => {
          if (!owned()) return { kind: 'skipped' };
          // 차례가 왔을 때 일시 정지 중이면 자리를 비우고 다시 기다립니다(다른 작업이 막히지 않게).
          if (r0.jobId && isPaused(r0.jobId)) return LATER;
          const gap = minIntervalMs(r0.engine) || 0;
          const wait = (lastStart.get(key) || 0) + gap - Date.now();
          if (gap && wait > 0) {
            try { await sleep(wait, signal); } catch { return { kind: 'skipped' }; }
            if (!owned()) return { kind: 'skipped' };
            // 간격을 기다리는 사이 일시 정지했으면 시작하지 않습니다.
            if (r0.jobId && isPaused(r0.jobId)) return LATER;
          }
          const job = { model: r0.model, prompt: r0.finalPrompt, aspect: r0.aspect, squareOnly: r0.squareOnly, transparent: Boolean(r0.transparent) };
          // 기준 이미지(PRD F12)는 '생성 중'으로 바꾸기 전에 읽습니다. 읽지 못하면 없이 보냅니다.
          // (읽는 사이 탭을 닫거나 취소해도 보내지 않은 요청이라 비용으로 기록되지 않습니다.)
          if (r0.refId) {
            job.reference = await (async () => getReference(r0))().catch(() => null);
            if (!owned()) return { kind: 'skipped' };
          }
          lastStart.set(key, Date.now());
          const started = Date.now();
          hooks.onStart?.(started);
          try {
            // 재시도 대기 중에 일시 정지하면 다음 요청은 재개할 때까지 미룹니다.
            const retrySleep = async (ms, sig) => {
              await (retry.sleep || defaultSleep)(ms, sig);
              await waitWhilePaused(r0.jobId, sig);
              if (sig?.aborted) throw new Error('aborted');
            };
            const out = await withRetry(() => adapterFor(r0.engine).generate(job, signal), {
              signal, delays: retry.delays || RETRY_DELAYS_MS, sleep: retrySleep, onRetry: hooks.onRetry,
            });
            return { kind: 'done', out, started, r0 };
          } catch (err) {
            return { kind: 'failed', err, started, r0 };
          }
        });
        if (res !== LATER) return res;
      }
    } finally {
      if (controllers.get(id) === ctrl) controllers.delete(id);
    }
  }

  return {
    run,
    wake,
    cancel(id) { controllers.get(id)?.abort(); },
    cancelAll() { for (const c of controllers.values()) c.abort(); },
    isActive: (id) => controllers.has(id),
  };
}
