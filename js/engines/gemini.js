// Gemini 어댑터 (E3, 즉시 모드). generateContent로 이미지를 받습니다(docs/m0-research.md 2장). 배치 모드는 M3.
// 키는 x-goog-api-key 헤더로만 보내고 URL 쿼리(?key=)에는 넣지 않습니다(PRD 7.4).

import { EngineError, withTimeout } from '../queue.js';
import { b64ToBlob } from './openrouter.js';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** 앱의 5개 비율은 Gemini 이미지 모델이 모두 지원합니다. reference: 화풍을 맞출 기준 이미지 { mime, data(base64) } (PRD F12) */
export function buildGeminiRequest({ prompt, aspect, reference = null }) {
  const parts = [{ text: prompt }];
  if (reference?.data) parts.push({ inlineData: { mimeType: reference.mime || 'image/jpeg', data: reference.data } });
  return {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: aspect || '1:1' },
    },
  };
}

const modelPath = (model) => `${GEMINI_BASE}/models/${encodeURIComponent(String(model).replace(/^models\//, ''))}:generateContent`;

/** HTTP 오류를 쉬운 말 오류로 바꿉니다. bodyText는 서버 응답(키 없음). */
export function toGeminiError(status, bodyText = '', retryAfter = null) {
  let detail = '';
  let reason = '';
  try {
    const j = JSON.parse(bodyText);
    detail = j?.error?.message || '';
    reason = (j?.error?.details || []).map((x) => x?.reason).filter(Boolean).join(',');
  } catch { detail = String(bodyText).slice(0, 200); }
  const retryAfterMs = Number(retryAfter) > 0 ? Number(retryAfter) * 1000 : 0;
  const short = detail ? ` (원문: ${detail.slice(0, 160)})` : '';
  const badKey = /API_KEY_INVALID|API key not valid|API_KEY/i.test(`${reason} ${detail}`);

  if (badKey || status === 401) return new EngineError('Gemini 키가 잘못되었습니다. 키 입력 창에서 다시 넣어 주세요.', { status, code: 'bad-key' });
  if (status === 400) {
    if (/billing|FAILED_PRECONDITION/i.test(detail)) return new EngineError(`이 키의 프로젝트에 결제가 연결되지 않아 이미지 모델을 쓸 수 없습니다. Google AI Studio에서 결제 설정을 확인해 주세요.${short}`, { status, code: 'gm-billing' });
    return new EngineError(`요청이 이 모델과 맞지 않습니다. 설정에서 모델 ID를 확인해 주세요.${short}`, { status });
  }
  if (status === 403) return new EngineError(`요청이 거부되었습니다. 키의 웹사이트 제한이나 API 제한에 이 앱 주소가 빠졌을 수 있습니다.${short}`, { status, code: 'gm-forbidden' });
  if (status === 404) return new EngineError(`Gemini에서 이 모델을 찾을 수 없습니다. 종료됐거나 ID가 바뀌었을 수 있으니 설정에서 모델 ID를 확인해 주세요.${short}`, { status, code: 'gm-model' });
  if (status === 429) {
    // 한도가 0인 경우(결제 미연결·무료 등급)는 기다려도 풀리지 않습니다.
    if (/limit:\s*0\b|free_tier|billing/i.test(detail)) {
      return new EngineError(`이 키로는 이미지 모델을 쓸 수 없습니다(사용 한도 0). Google AI Studio에서 결제와 사용 한도를 확인해 주세요.${short}`, { status, code: 'gm-billing' });
    }
    return new EngineError('Gemini 요청이 너무 많습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, retryAfterMs });
  }
  if (status >= 500) return new EngineError('Gemini에서 생성에 실패했습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, retryAfterMs });
  return new EngineError(`알 수 없는 오류(HTTP ${status})가 났습니다.${short}`, { status });
}

const BLOCK_TEXT = {
  SAFETY: '안전 기준에 걸려 이미지를 만들지 않았습니다.',
  IMAGE_SAFETY: '안전 기준에 걸려 이미지를 만들지 않았습니다.',
  PROHIBITED_CONTENT: '금지된 내용으로 판단해 이미지를 만들지 않았습니다.',
  IMAGE_PROHIBITED_CONTENT: '금지된 내용으로 판단해 이미지를 만들지 않았습니다.',
  BLOCKLIST: '차단 단어가 있어 이미지를 만들지 않았습니다.',
  RECITATION: '저작물과 너무 비슷해 이미지를 만들지 않았습니다.',
  IMAGE_RECITATION: '저작물과 너무 비슷해 이미지를 만들지 않았습니다.',
};

/** 응답에서 이미지를 꺼냅니다. 없으면 이유를 담은 오류를 던집니다. */
export function extractGeminiImage(json) {
  const block = json?.promptFeedback?.blockReason;
  if (block) throw new EngineError(`${BLOCK_TEXT[block] || '프롬프트가 차단되었습니다.'} 다른 표현이나 다른 엔진으로 시도해 주세요.`, { code: 'blocked' });
  const cand = json?.candidates?.[0];
  for (const part of cand?.content?.parts || []) {
    const d = part.inlineData || part.inline_data;
    if (d?.data) return { data: d.data, mime: d.mimeType || d.mime_type || 'image/png' };
  }
  const why = BLOCK_TEXT[cand?.finishReason] || '이미지가 돌아오지 않았습니다.';
  throw new EngineError(`${why} 다른 표현이나 다른 엔진으로 시도해 주세요.`, { code: 'no-image' });
}

function mapFetchFailure(err, signal) {
  if (err instanceof EngineError) return err;
  // fetch를 부른 뒤의 취소·끊김은 제공사가 이미 생성해 청구했을 수 있습니다.
  // 두 번 청구되지 않게 자동으로 다시 보내지 않고, 예상 금액을 사용량에 넣습니다(안전한 쪽).
  if (signal?.aborted) return new EngineError('취소했습니다. 이미 생성 중이었다면 비용이 청구되었을 수 있어 예상 금액을 사용량에 넣었습니다.', { code: 'aborted', charged: true });
  if (err?.name === 'TimeoutError') return new EngineError('120초 안에 응답이 없어 중단했습니다. 제공사에서 생성이 끝났다면 비용이 청구되었을 수 있습니다. 다시 시도하거나 다른 엔진을 써 주세요.', { code: 'timeout', charged: true });
  // 오프라인이면 요청이 나가지 않았으므로 안전하게 다시 시도합니다.
  if (globalThis.navigator?.onLine === false) return new EngineError('인터넷 연결이 끊겼습니다. 연결되면 다시 시도합니다.', { retryable: true, code: 'network' });
  return new EngineError('응답을 받기 전에 연결이 끊겼습니다. 요청이 이미 처리돼 비용이 청구되었을 수 있어 자동으로 다시 보내지 않았습니다. 확인 후 [다시 시도]를 눌러 주세요.', { code: 'network', charged: true });
}

export function createGeminiAdapter({ getKey, fetchImpl = (...a) => fetch(...a) }) {
  return {
    id: 'gemini',

    async generate(job, signal) {
      const key = getKey('gemini');
      if (!key) throw new EngineError('Gemini 키가 없습니다. 키 입력 창에서 넣어 주세요.', { code: 'no-key' });
      const sig = withTimeout(signal);
      let res;
      try {
        res = await fetchImpl(modelPath(job.model), {
          method: 'POST',
          headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
          body: JSON.stringify(buildGeminiRequest(job)),
          signal: sig,
        });
      } catch (err) {
        throw mapFetchFailure(err, signal);
      }
      if (!res.ok) throw toGeminiError(res.status, await res.text().catch(() => ''), res.headers.get('Retry-After'));

      // 여기부터는 요청이 처리된 뒤입니다. 실패해도 다시 보내지 않습니다(중복 과금 방지).
      let json;
      try {
        json = await res.json();
      } catch {
        if (signal?.aborted) throw new EngineError('취소했습니다. 이미 생성이 끝나 비용은 청구되었을 수 있습니다.', { code: 'aborted', charged: true });
        throw new EngineError('이미지는 만들어졌지만 받아 오지 못했습니다(비용은 청구되었을 수 있습니다). 다시 생성해 주세요.', { code: 'download-failed', charged: true });
      }
      // 차단·이미지 없음은 이미지 요금이 나가지 않으므로 사용량에 넣지 않습니다.
      const img = extractGeminiImage(json);
      let blob;
      try {
        blob = b64ToBlob(img.data, img.mime);
      } catch {
        throw new EngineError('이미지는 만들어졌지만 읽지 못했습니다(비용은 청구되었을 수 있습니다). 다시 생성해 주세요.', { code: 'download-failed', charged: true });
      }
      // 장당 가격표 기준 금액을 쓰므로 비용은 앱이 설정 단가로 기록합니다(추정 표시).
      return { blob, mime: blob.type || img.mime, costUsd: null, costIsEstimate: true, sentAspect: job.aspect };
    },

    async checkConnection() {
      const key = getKey('gemini');
      if (!key) return { ok: false, message: '키를 먼저 넣어 주세요.' };
      try {
        const res = await fetchImpl(`${GEMINI_BASE}/models?pageSize=1`, {
          headers: { 'x-goog-api-key': key },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) return { ok: true, message: '연결됨 (이미지 모델은 결제가 연결된 프로젝트 키여야 합니다)' };
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          return { ok: false, message: 'Gemini 키가 잘못되었거나 이 사이트에서 쓸 수 없게 제한되어 있습니다. 키와 웹사이트 제한을 확인해 주세요.' };
        }
        return { ok: false, message: `Gemini 연결 확인에 실패했습니다(HTTP ${res.status}).` };
      } catch {
        return { ok: false, message: '인터넷 연결을 확인해 주세요.' };
      }
    },

    /** 키로 쓸 수 있는 이미지 생성 모델 ID 목록 */
    async listImageModels() {
      const key = getKey('gemini');
      if (!key) throw new EngineError('Gemini 키가 없습니다. 키 입력 창에서 넣어 주세요.', { code: 'no-key' });
      const res = await fetchImpl(`${GEMINI_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw toGeminiError(res.status, await res.text().catch(() => ''));
      const j = await res.json();
      return (j?.models || [])
        .filter((m) => /image/i.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => ({ id: String(m.name).replace(/^models\//, ''), label: m.displayName || m.name }));
    },
  };
}
