// 엔진별 동시 처리 제한과 재시도 (PRD 7.6)

/** 엔진 오류. message는 사용자에게 보여 줄 쉬운 말(무슨 일 + 다음 행동)입니다. 키는 절대 담지 않습니다. */
export class EngineError extends Error {
  /** charged: 요청이 이미 성공해 비용이 나갔을 수 있음. chargedUsd: 알고 있는 실제 비용(null이면 모름) */
  constructor(message, { status = 0, retryable = false, code = '', retryAfterMs = 0, charged = false, chargedUsd = null } = {}) {
    super(message);
    this.name = 'EngineError';
    this.status = status;
    this.retryable = retryable;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
    this.charged = charged;
    this.chargedUsd = chargedUsd;
  }
}

export const REQUEST_TIMEOUT_MS = 120_000;

/** 사용자 취소 신호와 120초 시간 제한을 합칩니다. */
export function withTimeout(signal, ms = REQUEST_TIMEOUT_MS) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export const RETRY_DELAYS_MS = Object.freeze([2000, 4000, 8000]);

const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
  });

function abortError() {
  return new EngineError('취소했습니다.', { code: 'aborted' });
}

/**
 * fn을 실행하고, 재시도할 수 있는 오류(네트워크·429·5xx)면 2초→4초→8초 뒤 다시 시도합니다.
 * onRetry(attempt, error, delayMs)로 진행 상황을 알립니다.
 */
export async function withRetry(fn, { signal, delays = RETRY_DELAYS_MS, sleep = defaultSleep, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (signal?.aborted || err?.code === 'aborted') throw err;
      const retryable = err instanceof EngineError ? err.retryable : false;
      if (!retryable || attempt >= delays.length) throw err;
      const delay = Math.max(delays[attempt], err.retryAfterMs || 0);
      onRetry?.(attempt + 1, err, delay);
      await sleep(delay, signal);
    }
  }
}

/** 키(엔진)별로 동시에 실행하는 작업 수를 제한합니다. */
export function createLimiter(getLimit) {
  const running = new Map();
  const waiting = new Map();

  function next(key) {
    const q = waiting.get(key);
    if (!q?.length) return;
    if ((running.get(key) || 0) >= Math.max(1, getLimit(key) | 0)) return;
    const { task, resolve, reject } = q.shift();
    running.set(key, (running.get(key) || 0) + 1);
    Promise.resolve()
      .then(task)
      .then(resolve, reject)
      .finally(() => {
        running.set(key, running.get(key) - 1);
        next(key);
      });
  }

  return function run(key, task) {
    return new Promise((resolve, reject) => {
      if (!waiting.has(key)) waiting.set(key, []);
      waiting.get(key).push({ task, resolve, reject });
      next(key);
    });
  };
}
