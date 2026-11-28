// 이미지 작업실(Paste n Create)용 Cloudflare Worker: 브라우저 앱 → 이 Worker → Workers AI(FLUX)
//
// 준비(Cloudflare 대시보드, 앱 설정 화면에 같은 안내가 있습니다)
// 1. Workers & Pages → 만들기 → Worker(Hello World) → 이 코드를 붙여 넣고 배포
// 2. Worker 설정 → 바인딩 → Workers AI 추가, 변수 이름 AI
// 3. Worker 설정 → 변수와 비밀
//    - APP_TOKEN: 앱 접속용 비밀번호. 반드시 "비밀(Secret)"로 저장하고 코드에는 쓰지 않습니다.
//    - ALLOWED_ORIGINS: 앱 주소 목록(쉼표로 구분). 예: https://아이디.github.io,http://localhost:8000
//
// 이 Worker는 FLUX 이미지 모델(@cf/black-forest-labs/)만 중계합니다.

const MODEL_PREFIX = '@cf/black-forest-labs/';
const DEFAULT_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const MAX_PROMPT = 2048;

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body, status, cors) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

/** 길이가 같을 때 글자를 모두 비교합니다(비교 시간으로 토큰을 짐작하지 못하게). */
function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Workers AI 오류를 앱이 알아듣는 상태 코드로 바꿉니다. */
function mapAiError(e) {
  const msg = String(e?.message || e || '').slice(0, 300);
  if (/\b(3036|4006)\b|daily free allocation|neurons/i.test(msg)) return { status: 429, code: 'cf-quota', error: msg };
  if (/5035|workers paid|paid plan/i.test(msg)) return { status: 403, code: 'cf-paid-only', error: msg };
  if (/\b(8007|3030)\b|nsfw/i.test(msg)) return { status: 400, code: 'cf-nsfw', error: msg };
  if (/3040|capacity|overloaded/i.test(msg)) return { status: 503, code: 'cf-busy', error: msg };
  if (/5007|no such model|not found/i.test(msg)) return { status: 404, code: 'cf-model', error: msg };
  if (/input|invalid|schema|validation/i.test(msg)) return { status: 400, code: 'cf-input', error: msg };
  return { status: 500, code: 'cf-error', error: msg };
}

/** 너비·높이: 256~2048, 16의 배수(없으면 0 = 모델 기본값). 큰 값으로 뉴런을 많이 쓰지 못하게 합니다. */
function clampSize(v) {
  const n = Number(v) | 0;
  if (n <= 0) return 0;
  return Math.round(Math.min(2048, Math.max(256, n)) / 16) * 16;
}

/** FLUX.2 계열은 멀티파트 폼으로 받습니다. */
async function runFlux2(env, model, { prompt, width, height }) {
  const form = new FormData();
  form.append('prompt', prompt);
  if (width) form.append('width', String(width));
  if (height) form.append('height', String(height));
  const req = new Request('http://form.local', { method: 'POST', body: form });
  return env.AI.run(model, { multipart: { body: req.body, contentType: req.headers.get('content-type') } });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const originOk = allowed.includes(origin);
    const cors = originOk ? corsHeaders(origin) : {};

    if (req.method === 'OPTIONS') return new Response(null, { status: originOk ? 204 : 403, headers: cors });
    if (!originOk) return json({ error: 'origin not allowed', code: 'origin' }, 403, cors);
    if (!env.APP_TOKEN) return json({ error: 'APP_TOKEN is not set', code: 'no-token' }, 500, cors);
    if (!env.AI) return json({ error: 'Workers AI binding AI is not set', code: 'no-binding' }, 500, cors);

    const auth = req.headers.get('Authorization') || '';
    if (!sameToken(auth, `Bearer ${env.APP_TOKEN}`)) return json({ error: 'unauthorized', code: 'bad-token' }, 401, cors);

    // 연결 확인
    if (req.method === 'GET') return json({ ok: true, service: 'pnc-cf-image-proxy', version: 1 }, 200, cors);
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405, cors);

    let input;
    try { input = await req.json(); } catch { return json({ error: 'invalid json', code: 'cf-input' }, 400, cors); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ error: 'invalid body', code: 'cf-input' }, 400, cors);
    const model = typeof input.model === 'string' && input.model ? input.model : DEFAULT_MODEL;
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    if (!model.startsWith(MODEL_PREFIX)) return json({ error: 'model not allowed', code: 'cf-model' }, 400, cors);
    if (!prompt || prompt.length > MAX_PROMPT) return json({ error: `prompt must be 1-${MAX_PROMPT} chars`, code: 'cf-input' }, 400, cors);

    try {
      const out = model.includes('/flux-2-')
        ? await runFlux2(env, model, { prompt, width: clampSize(input.width), height: clampSize(input.height) })
        : await env.AI.run(model, { prompt, steps: Math.min(8, Math.max(1, input.steps | 0 || 4)) });
      // 결과는 { image: base64 } 또는 이미지 스트림입니다. 변환하지 않고 그대로 넘깁니다(Worker CPU 시간 절약).
      if (out instanceof ReadableStream) {
        return new Response(out, { headers: { ...cors, 'Content-Type': 'image/png' } });
      }
      if (!out?.image) return json({ error: 'no image in result', code: 'cf-no-image' }, 502, cors);
      return json({ image: out.image }, 200, cors);
    } catch (e) {
      const m = mapAiError(e);
      return json({ error: m.error, code: m.code }, m.status, cors);
    }
  },
};
