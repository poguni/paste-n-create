// OpenRouter 어댑터 (E1 유료, E2 무료). Images API: POST /api/v1/images (docs/m0-research.md 1장)
// 키는 getKey('openrouter')로만 받아 Authorization 헤더에 넣습니다. 다른 주소에는 보내지 않습니다.

import { EngineError, withTimeout, REQUEST_TIMEOUT_MS } from '../queue.js';

export const OR_BASE = 'https://openrouter.ai/api/v1';
export { REQUEST_TIMEOUT_MS };

/** 'W:H' 문자열을 비율 숫자로. 'auto' 등은 NaN */
function ratio(a) {
  const [w, h] = String(a).split(':').map(Number);
  return w > 0 && h > 0 ? w / h : NaN;
}

/** 모델이 지원하는 비율 중 가장 가까운 값을 고릅니다. 목록이 없으면 원래 값을 씁니다. */
export function nearestAspect(aspect, supported) {
  const list = (supported || []).filter((v) => Number.isFinite(ratio(v)));
  if (!list.length || list.includes(aspect)) return aspect;
  const target = Math.log(ratio(aspect));
  return list.reduce((best, v) =>
    Math.abs(Math.log(ratio(v)) - target) < Math.abs(Math.log(ratio(best)) - target) ? v : best);
}

/** Images API 요청 본문. info는 모델 목록(catalog)의 항목으로, 지원하는 값만 보냅니다. */
export function buildImageRequest({ model, prompt, aspect, transparent = false, reference = null }, info) {
  const body = { model, prompt };
  const params = info?.params || null;
  if (!params || params.includes('aspect_ratio')) {
    body.aspect_ratio = nearestAspect(aspect, info?.aspects);
  }
  if (params?.includes('n')) body.n = 1;
  if (transparent && params?.includes('background')) {
    body.background = 'transparent';
    if (params.includes('output_format')) body.output_format = 'png';
  }
  // 기준 이미지(PRD F12): 참조 이미지를 받는 모델에만 보냅니다.
  if (reference?.data && params?.includes('input_references')) {
    body.input_references = [{ type: 'image_url', image_url: { url: `data:${reference.mime || 'image/jpeg'};base64,${reference.data}` } }];
  }
  return body;
}

/** base64 앞부분으로 이미지 형식을 짐작합니다. */
export function sniffB64Mime(b64, fallback = 'image/png') {
  if (b64.startsWith('/9j/')) return 'image/jpeg';
  if (b64.startsWith('iVBOR')) return 'image/png';
  if (b64.startsWith('UklGR')) return 'image/webp';
  return fallback;
}

export function b64ToBlob(b64, mime = 'image/png') {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/** HTTP 오류를 쉬운 말 오류로 바꿉니다. bodyText는 서버 응답(키 없음). */
export function toEngineError(status, bodyText = '', retryAfter = null) {
  let detail = '';
  let limitSource = '';
  try {
    const j = JSON.parse(bodyText);
    detail = j?.error?.message || '';
    limitSource = j?.error?.metadata?.limit_source || '';
  } catch { detail = String(bodyText).slice(0, 200); }
  const retryAfterMs = Number(retryAfter) > 0 ? Number(retryAfter) * 1000 : 0;
  const short = detail ? ` (원문: ${detail.slice(0, 160)})` : '';

  if (status === 400) return new EngineError(`요청이 이 모델과 맞지 않습니다. 설정에서 모델 ID와 옵션을 확인해 주세요.${short}`, { status });
  if (status === 401) return new EngineError('OpenRouter 키가 잘못되었습니다. 키 입력 창에서 다시 넣어 주세요.', { status, code: 'bad-key' });
  if (status === 402) {
    if (limitSource === 'openrouter_in_flight_budget') {
      return new EngineError('OpenRouter가 동시 요청 예산을 잠시 넘었다고 알려 왔습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, retryAfterMs });
    }
    return new EngineError('OpenRouter 크레딧이 부족합니다. 대시보드에서 잔액을 확인하거나 무료 엔진을 써 주세요.', { status, code: 'no-credit' });
  }
  if (status === 403) {
    if (limitSource === 'openrouter_key_limit') {
      return new EngineError('이 키의 사용 한도에 다다랐습니다. OpenRouter 대시보드에서 키 한도를 확인해 주세요.', { status, code: 'key-limit' });
    }
    return new EngineError(`요청이 거부되었습니다. 프롬프트 내용이 제한에 걸렸을 수 있습니다.${short}`, { status });
  }
  if (status === 404) return new EngineError(`모델을 찾을 수 없습니다. 설정에서 모델 ID를 확인해 주세요.${short}`, { status });
  if (status === 413) return new EngineError('요청이 너무 큽니다. 참조 이미지를 줄여 주세요.', { status });
  if (status === 429) return new EngineError('요청이 너무 많습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, retryAfterMs });
  if (status >= 500) return new EngineError('모델 제공사에서 생성에 실패했습니다(요금은 청구되지 않습니다). 다시 시도하거나 다른 엔진을 써 주세요.', { status, retryable: true, retryAfterMs });
  return new EngineError(`알 수 없는 오류(HTTP ${status})가 났습니다.${short}`, { status });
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

/**
 * catalog: Map<modelId, { params: string[], aspects: string[] }>
 * fetchImpl은 테스트에서 바꿔 끼울 수 있습니다.
 */
export function createOpenRouterAdapter({ getKey, getCatalog = () => null, fetchImpl = (...a) => fetch(...a) }) {
  return {
    id: 'openrouter',

    async generate(job, signal) {
      const key = getKey('openrouter');
      if (!key) throw new EngineError('OpenRouter 키가 없습니다. 키 입력 창에서 넣어 주세요.', { code: 'no-key' });
      const info = getCatalog()?.get(job.model);
      const body = buildImageRequest(job, info);
      const sig = withTimeout(signal);
      let res;
      try {
        res = await fetchImpl(`${OR_BASE}/images`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            'X-Title': 'Paste n Create',
          },
          body: JSON.stringify(body),
          signal: sig,
        });
      } catch (err) {
        throw mapFetchFailure(err, signal);
      }
      if (!res.ok) throw toEngineError(res.status, await res.text().catch(() => ''), res.headers.get('Retry-After'));

      // 여기부터는 생성이 끝나 비용이 나간 뒤입니다. 실패해도 생성 전체를 다시 하지 않습니다(중복 과금 방지).
      let cost = null;
      try {
        const json = await res.json();
        cost = typeof json?.usage?.cost === 'number' ? json.usage.cost : null;
        const item = json?.data?.[0];
        let blob;
        if (item?.b64_json) {
          blob = b64ToBlob(item.b64_json, item.media_type || 'image/png');
        } else if (item?.url) {
          // 서명된 결과 주소입니다. 키를 붙이지 않고 받습니다.
          const r = await fetchImpl(item.url, { signal: sig });
          if (!r.ok) throw new Error(`download ${r.status}`);
          blob = await r.blob();
        } else {
          throw new EngineError('이미지가 돌아오지 않았습니다. 프롬프트가 제한에 걸렸을 수 있습니다. 다른 표현이나 다른 엔진으로 시도해 주세요.', { code: 'no-image', charged: cost !== 0, chargedUsd: cost });
        }
        return {
          blob,
          mime: blob.type || item.media_type || 'image/png',
          costUsd: cost,
          costIsEstimate: cost === null,
          sentAspect: body.aspect_ratio || null,
        };
      } catch (err) {
        if (err instanceof EngineError) throw err;
        if (signal?.aborted) throw new EngineError('취소했습니다. 이미 생성이 끝나 비용은 청구되었을 수 있습니다.', { code: 'aborted', charged: true, chargedUsd: cost });
        if (err?.name === 'TimeoutError') throw new EngineError('이미지를 받는 중 120초가 지나 중단했습니다. 비용은 청구되었을 수 있습니다. 다시 생성해 주세요.', { code: 'timeout', charged: true, chargedUsd: cost });
        throw new EngineError('이미지는 만들어졌지만 받아 오지 못했습니다(비용은 청구되었습니다). 다시 생성해 주세요.', { code: 'download-failed', charged: true, chargedUsd: cost });
      }
    },

    /** 가벼운 요청으로 키를 확인합니다. */
    async checkConnection() {
      const key = getKey('openrouter');
      if (!key) return { ok: false, message: '키를 먼저 넣어 주세요.' };
      try {
        const res = await fetchImpl(`${OR_BASE}/key`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { ok: false, message: toEngineError(res.status, await res.text().catch(() => '')).message };
        const d = (await res.json())?.data || {};
        const remain = typeof d.limit_remaining === 'number' ? ` · 키 남은 한도 $${d.limit_remaining.toFixed(2)}` : ' · 키 한도 없음(전용 한도 키 권장)';
        return { ok: true, message: `연결됨${remain}` };
      } catch (err) {
        return { ok: false, message: err?.name === 'TimeoutError' ? '15초 안에 응답이 없습니다. 잠시 후 다시 확인해 주세요.' : '인터넷 연결을 확인해 주세요.' };
      }
    },
  };
}

/** /images/models 응답을 앱에서 쓰는 작은 형태로 줄입니다. */
export function compactCatalog(json) {
  const out = [];
  for (const m of json?.data || []) {
    if (!m?.id) continue;
    const sp = m.supported_parameters || {};
    out.push({
      id: m.id,
      name: m.name || m.id,
      params: Object.keys(sp),
      aspects: Array.isArray(sp.aspect_ratio?.values) ? sp.aspect_ratio.values.filter((v) => v !== 'auto') : [],
    });
  }
  return out;
}

export function isPricingFree(pricing) {
  return Array.isArray(pricing) && pricing.length > 0 && pricing.every((p) => Number(p.cost_usd) === 0);
}

/** 가격 표에서 장당 가격을 추정합니다. 장당 과금이면 1K(또는 첫 값), 아니면 null(토큰·메가픽셀 과금) */
export function perImagePrice(pricing) {
  const out = (pricing || []).filter((p) => p.billable === 'output_image');
  const perImage = out.filter((p) => p.unit === 'image');
  if (perImage.length) {
    const k1 = perImage.find((p) => String(p.variant).toLowerCase() === '1k');
    return Number((k1 || perImage[0]).cost_usd);
  }
  const mp = out.find((p) => p.unit === 'megapixel');
  if (mp) return Number(mp.cost_usd); // 1024×1024 ≈ 1MP
  return null;
}

/** 키 없이 모델 목록과 무료 모델을 불러옵니다. */
export async function fetchCatalog(fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl(`${OR_BASE}/images/models`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new EngineError(`OpenRouter 모델 목록을 불러오지 못했습니다(HTTP ${res.status}).`, { status: res.status });
  const models = compactCatalog(await res.json());
  const free = [];
  // 가격이 0인지 확인된 모델만 무료로 분류합니다(확인하지 못하면 넣지 않음).
  for (const m of models.filter((x) => x.id.endsWith(':free'))) {
    try {
      if (isPricingFree(await fetchEndpointsPricing(m.id, fetchImpl))) free.push(m.id);
    } catch { /* 확인 실패: 무료로 보지 않음 */ }
  }
  return { fetchedAt: Date.now(), models, free };
}

export async function fetchEndpointsPricing(modelId, fetchImpl = (...a) => fetch(...a)) {
  const res = await fetchImpl(`${OR_BASE}/images/models/${modelId}/endpoints`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const j = await res.json();
  return (j?.endpoints || []).flatMap((e) => e.pricing || []);
}
