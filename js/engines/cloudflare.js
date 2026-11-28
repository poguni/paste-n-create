// Cloudflare Workers AI 어댑터 (E4). 사용자 계정의 Worker(worker/cf-image-proxy.js)를 거쳐 호출합니다(PRD 7.3).
// Worker 접속 토큰은 getKey('cloudflare')로만 받아 Authorization 헤더에 넣습니다. Worker 주소는 설정에 저장합니다(비밀 아님).

import { EngineError, withTimeout } from '../queue.js';
import { b64ToBlob, sniffB64Mime } from './openrouter.js';

/** FLUX.2용 너비·높이: 약 1메가픽셀, 16의 배수 */
export function sizeForAspect(aspect) {
  const [w, h] = String(aspect).split(':').map(Number);
  const r = w > 0 && h > 0 ? w / h : 1;
  const area = 1024 * 1024;
  const round16 = (n) => Math.max(256, Math.round(n / 16) * 16);
  return { width: round16(Math.sqrt(area * r)), height: round16(Math.sqrt(area / r)) };
}

export function buildCfRequest({ model, prompt, aspect, squareOnly }) {
  if (squareOnly) return { body: { model, prompt, steps: 4 }, sentAspect: '1:1' };
  const { width, height } = sizeForAspect(aspect);
  return { body: { model, prompt, width, height }, sentAspect: aspect };
}

/** Worker 응답 오류를 쉬운 말로 바꿉니다. */
export function toCfError(status, bodyText = '') {
  let code = '';
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    code = j?.code || '';
    detail = j?.error || '';
  } catch { detail = String(bodyText).slice(0, 200); }
  const short = detail ? ` (원문: ${String(detail).slice(0, 160)})` : '';
  if (status === 401) return new EngineError('Cloudflare Worker 토큰이 맞지 않습니다. 키 입력 창에서 APP_TOKEN 값을 다시 넣어 주세요.', { status, code: 'bad-key' });
  // 4006: 하루 무료 한도 소진(커뮤니티 보고). 예전 Worker 코드여도 원문으로 알아봅니다.
  if (code === 'cf-quota' || /\b(3036|4006)\b|daily free allocation/i.test(detail)) {
    const e = new EngineError('오늘 Cloudflare 무료 한도를 다 썼습니다. 한국 시간 오전 9시에 초기화됩니다. 다른 엔진으로 만들어 주세요.', { status, code: 'cf-quota' });
    e.quotaConfirmed = true;
    return e;
  }
  if (status === 429) return new EngineError('Cloudflare 요청이 너무 많습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, code: 'cf-busy' });
  if (code === 'cf-no-image') return new EngineError('이미지가 돌아오지 않았습니다. 다른 표현이나 다른 엔진으로 시도해 주세요.', { status, code, charged: true });
  if (code === 'cf-paid-only') return new EngineError(`이 모델은 Cloudflare 무료 플랜에서 쓸 수 없습니다. 설정에서 FLUX.1 schnell 같은 다른 모델을 골라 주세요.${short}`, { status, code });
  if (code === 'no-token' || code === 'no-binding') {
    return new EngineError(`Worker 설정이 덜 끝났습니다. Cloudflare 대시보드에서 ${code === 'no-token' ? 'APP_TOKEN 비밀' : 'Workers AI 바인딩(변수 이름 AI)'}을 추가해 주세요.`, { status, code: 'cf-setup' });
  }
  if (code === 'origin' || status === 403) return new EngineError('Worker가 이 앱 주소를 허용하지 않습니다. Worker 변수 ALLOWED_ORIGINS에 이 앱 주소를 넣어 주세요.', { status, code: 'cf-setup' });
  if (code === 'cf-model' || status === 404) return new EngineError(`Cloudflare에서 이 모델을 찾을 수 없습니다. 설정에서 모델 ID를 확인해 주세요.${short}`, { status, code: 'cf-model' });
  // 안전 필터: 예전 Worker 코드(cf-input으로 보냄)여도 원문으로 알아봅니다.
  if (code === 'cf-nsfw' || /\b(8007|3030)\b|nsfw/i.test(detail)) {
    return new EngineError(`Cloudflare 안전 필터가 이 프롬프트를 부적절한 내용으로 판단해 막았습니다. 이 필터는 평범한 단어도 잘못 막는 일이 있습니다. 표현을 조금 바꾸거나(예: 대상을 영어로 자세히 묘사) 다른 엔진으로 만들어 주세요.${short}`, { status, code: 'cf-nsfw' });
  }
  if (status === 400) return new EngineError(`요청이 이 모델과 맞지 않습니다. 프롬프트는 2,048자까지입니다.${short}`, { status, code: 'cf-input' });
  if (status >= 500) return new EngineError('Cloudflare에서 생성에 실패했습니다. 잠시 후 다시 시도합니다.', { status, retryable: true, code: code || 'cf-error' });
  return new EngineError(`알 수 없는 오류(HTTP ${status})가 났습니다.${short}`, { status });
}

function mapFetchFailure(err, signal) {
  if (err instanceof EngineError) return err;
  // 무료 한도(뉴런)는 이미 쓰였을 수 있어 사용량 추정에 넣습니다(charged). 돈은 나가지 않습니다.
  if (signal?.aborted) return new EngineError('취소했습니다.', { code: 'aborted', charged: true });
  if (err?.name === 'TimeoutError') return new EngineError('120초 안에 응답이 없어 중단했습니다. 다시 시도하거나 다른 엔진을 써 주세요.', { code: 'timeout', charged: true });
  // CORS 거부(ALLOWED_ORIGINS 누락)도 브라우저에서는 네트워크 오류로 보입니다.
  return new EngineError('Worker에 연결하지 못했습니다. 인터넷 연결, Worker 주소, Worker의 ALLOWED_ORIGINS에 이 앱 주소가 있는지 확인해 주세요.', { retryable: true, code: 'network' });
}

export function createCloudflareAdapter({ getKey, getWorkerUrl, fetchImpl = (...a) => fetch(...a) }) {
  function target() {
    const url = getWorkerUrl();
    if (!url) throw new EngineError('Cloudflare Worker 주소가 없습니다. 설정 > Cloudflare에서 Worker를 연결해 주세요.', { code: 'cf-setup' });
    return url;
  }

  return {
    id: 'cloudflare',

    async generate(job, signal) {
      const url = target();
      const token = getKey('cloudflare');
      if (!token) throw new EngineError('Cloudflare Worker 토큰이 없습니다. 키 입력 창에서 넣어 주세요.', { code: 'no-key' });
      const { body, sentAspect } = buildCfRequest(job);
      const sig = withTimeout(signal);
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: sig,
        });
      } catch (err) {
        throw mapFetchFailure(err, signal);
      }
      if (!res.ok) throw toCfError(res.status, await res.text().catch(() => ''));
      try {
        const type = res.headers.get('Content-Type') || '';
        let blob;
        if (type.startsWith('image/')) {
          blob = await res.blob();
        } else {
          const j = await res.json();
          if (typeof j?.image !== 'string' || !j.image) throw new EngineError('이미지가 돌아오지 않았습니다. 다른 표현이나 다른 엔진으로 시도해 주세요.', { code: 'no-image', charged: true });
          blob = b64ToBlob(j.image, sniffB64Mime(j.image, 'image/jpeg'));
        }
        return { blob, mime: blob.type || 'image/jpeg', costUsd: 0, costIsEstimate: false, sentAspect };
      } catch (err) {
        if (err instanceof EngineError) throw err;
        if (signal?.aborted) throw new EngineError('취소했습니다.', { code: 'aborted', charged: true });
        throw new EngineError('이미지는 만들어졌지만 받아 오지 못했습니다. 다시 생성해 주세요(무료 한도는 쓰였을 수 있습니다).', { code: 'download-failed', charged: true });
      }
    },

    async checkConnection() {
      let url;
      try { url = target(); } catch (err) { return { ok: false, message: err.message }; }
      const token = getKey('cloudflare');
      if (!token) return { ok: false, message: '토큰을 먼저 넣어 주세요.' };
      try {
        const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { ok: false, message: toCfError(res.status, await res.text().catch(() => '')).message };
        const j = await res.json().catch(() => null);
        if (j?.service !== 'pnc-cf-image-proxy') return { ok: false, message: '응답은 왔지만 이 앱용 Worker 코드가 아닙니다. 설정의 Worker 코드를 붙여 넣고 다시 배포해 주세요.' };
        return { ok: true, message: '연결됨' };
      } catch (err) {
        return { ok: false, message: err?.name === 'TimeoutError' ? '15초 안에 응답이 없습니다. Worker 주소를 확인해 주세요.' : 'Worker에 연결하지 못했습니다. Worker 주소와 ALLOWED_ORIGINS에 이 앱 주소가 있는지 확인해 주세요.' };
      }
    },
  };
}
