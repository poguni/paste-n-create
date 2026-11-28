// Gemini 배치 모드 (E3 배치, PRD F4). batchGenerateContent로 한 번에 제출하고 작업 이름(batches/…)으로 상태를 확인합니다.
// 가격은 즉시 모드의 50%, 처리 목표는 24시간, 48시간이 지나면 만료됩니다. 키는 x-goog-api-key 헤더로만 보냅니다.
// 공식 문서끼리 표기가 엇갈려(상태: metadata.state / state, JOB_STATE_* / BATCH_STATE_*, 결과: response.inlinedResponses /
// response.output.inlinedResponses / dest.inlinedResponses) 여러 위치를 모두 확인합니다(docs/m0-research.md 2.3).

import { EngineError } from '../queue.js';
import { GEMINI_BASE, buildGeminiRequest, toGeminiError, extractGeminiImage } from './gemini.js';
import { b64ToBlob } from './openrouter.js';

export const BATCH_PRICE_FACTOR = 0.5;
export const MAX_BATCH_REQUESTS = 200;

/** 제출 본문. items: [{ key, prompt, aspect }] */
export function buildBatchBody(model, items, displayName = 'paste-n-create') {
  return {
    batch: {
      display_name: displayName,
      input_config: {
        requests: {
          requests: items.map((it) => ({ request: buildGeminiRequest(it), metadata: { key: it.key } })),
        },
      },
    },
  };
}

/** 상태 문자열을 앱 상태로 바꿉니다. */
export function normalizeBatchState(json) {
  const raw = String(json?.metadata?.state || json?.state || json?.batch?.state || '').toUpperCase();
  if (/SUCCEEDED/.test(raw)) return 'succeeded';
  if (/FAILED/.test(raw)) return 'failed';
  if (/CANCELL?ED/.test(raw)) return 'cancelled';
  if (/EXPIRED/.test(raw)) return 'expired';
  if (/RUNNING/.test(raw)) return 'running';
  if (/PENDING|UNSPECIFIED|QUEUED/.test(raw)) return 'pending';
  // done:true인데 상태가 없으면 결과 유무로 판단
  if (json?.done) return json.error ? 'failed' : 'succeeded';
  return 'pending';
}

/** 결과 목록을 찾아 돌려줍니다. 없으면 null */
export function findInlinedResponses(json) {
  const cands = [
    json?.response?.inlinedResponses,
    json?.response?.output?.inlinedResponses,
    json?.output?.inlinedResponses,
    json?.dest?.inlinedResponses,
    json?.metadata?.output?.inlinedResponses,
    json?.response?.dest?.inlinedResponses,
  ];
  for (const c of cands) {
    if (Array.isArray(c)) return c;
    if (Array.isArray(c?.inlinedResponses)) return c.inlinedResponses;
  }
  return null;
}

/**
 * 결과 하나를 해석합니다. 이미지가 있으면 { blob, mime }, 아니면 { error, charged:false }.
 * @param {object} item 결과 목록의 항목({ response } 또는 { error }, metadata.key가 있을 수 있음)
 */
export function readBatchItem(item) {
  if (item?.error) {
    return { error: `Gemini 배치에서 이 항목을 만들지 못했습니다. ${item.error.message ? `(원문: ${String(item.error.message).slice(0, 160)})` : ''}`.trim() };
  }
  try {
    const img = extractGeminiImage(item?.response);
    const blob = b64ToBlob(img.data, img.mime);
    return { blob, mime: blob.type || img.mime };
  } catch (err) {
    return { error: err instanceof EngineError ? err.message : '배치 결과의 이미지를 읽지 못했습니다. 다시 생성해 주세요.' };
  }
}

/** 결과를 요청 key(결과 ID)에 맞춥니다. 결과에 key가 없으면 제출 순서로 맞춥니다. */
export function matchBatchResults(list, keys) {
  const out = new Map();
  list.forEach((item, i) => {
    // keys는 제출할 때의 위치(batchIndex)로 채운 배열입니다. 지운 항목 자리는 비어 있습니다.
    const key = item?.metadata?.key || item?.key || keys[i];
    if (key) out.set(key, readBatchItem(item));
  });
  return out;
}

export function createGeminiBatchClient({ getKey, fetchImpl = (...a) => fetch(...a) }) {
  function key() {
    const k = getKey('gemini');
    if (!k) throw new EngineError('Gemini 키가 없습니다. 키 입력 창에서 넣어 주세요.', { code: 'no-key' });
    return k;
  }
  const headers = (k) => ({ 'x-goog-api-key': k, 'Content-Type': 'application/json' });
  const batchUrl = (name) => `${GEMINI_BASE}/${String(name).replace(/^\/+/, '')}`;

  return {
    /** 제출하고 작업 이름(batches/…)을 돌려줍니다. 제출은 같은 요청을 두 번 보내면 두 번 만들어지므로 재시도하지 않습니다. */
    async submit(model, items) {
      const k = key();
      const url = `${GEMINI_BASE}/models/${encodeURIComponent(String(model).replace(/^models\//, ''))}:batchGenerateContent`;
      let res;
      try {
        res = await fetchImpl(url, { method: 'POST', headers: headers(k), body: JSON.stringify(buildBatchBody(model, items)), signal: AbortSignal.timeout(60_000) });
      } catch {
        throw new EngineError('배치 제출 중 연결이 끊겼습니다. 제출됐을 수 있으니 Google AI Studio에서 배치 목록을 확인한 뒤 다시 시도해 주세요.', { code: 'network' });
      }
      if (!res.ok) throw toGeminiError(res.status, await res.text().catch(() => ''));
      const j = await res.json().catch(() => null);
      const name = j?.name || j?.batch?.name;
      if (!name || !/^batches\//.test(name)) throw new EngineError('배치 작업 이름을 받지 못했습니다. Google AI Studio에서 배치 목록을 확인해 주세요.', { code: 'gm-batch' });
      return { name };
    },

    /** 상태를 확인합니다. 끝났으면 results(Map key -> { blob } | { error })를 함께 돌려줍니다. */
    async status(name, keys = []) {
      const k = key();
      const res = await fetchImpl(batchUrl(name), { headers: { 'x-goog-api-key': k }, signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return { state: 'missing', results: null, error: '배치를 찾을 수 없습니다(만료되었거나 삭제됨).' };
      if (!res.ok) throw toGeminiError(res.status, await res.text().catch(() => ''));
      const j = await res.json();
      const state = normalizeBatchState(j);
      // 취소된 배치도 이미 끝난 항목의 결과가 있을 수 있어 함께 읽습니다.
      if (state !== 'succeeded' && state !== 'cancelled') return { state, results: null, error: j?.error?.message || '' };
      const list = findInlinedResponses(j);
      if (!list) {
        if (state === 'cancelled') return { state, results: null, error: '' };
        // 결과가 파일(responsesFile)로 왔거나 위치가 바뀐 경우: 청구는 됐을 수 있습니다.
        return { state: 'failed', results: null, resultsMissing: true, error: '배치는 끝났지만 결과를 찾지 못했습니다. Google AI Studio에서 결과를 확인해 주세요.' };
      }
      return { state, results: matchBatchResults(list, keys) };
    },

    async cancel(name) {
      const k = key();
      const res = await fetchImpl(`${batchUrl(name)}:cancel`, { method: 'POST', headers: headers(k), signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw toGeminiError(res.status, await res.text().catch(() => ''));
      return true;
    },
  };
}
