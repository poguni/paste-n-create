// Gemini 어댑터. M1에서는 키 연결 확인만 제공합니다. 생성(즉시·배치)은 M2·M3에서 추가합니다.
// 키는 x-goog-api-key 헤더로만 보내고 URL 쿼리(?key=)에는 넣지 않습니다(PRD 7.4).

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function createGeminiAdapter({ getKey, fetchImpl = (...a) => fetch(...a) }) {
  return {
    id: 'gemini',
    async checkConnection() {
      const key = getKey('gemini');
      if (!key) return { ok: false, message: '키를 먼저 넣어 주세요.' };
      try {
        const res = await fetchImpl(`${GEMINI_BASE}/models?pageSize=1`, {
          headers: { 'x-goog-api-key': key },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) return { ok: true, message: '연결됨' };
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          return { ok: false, message: 'Gemini 키가 잘못되었거나 이 사이트에서 쓸 수 없게 제한되어 있습니다. 키와 웹사이트 제한을 확인해 주세요.' };
        }
        return { ok: false, message: `Gemini 연결 확인에 실패했습니다(HTTP ${res.status}).` };
      } catch {
        return { ok: false, message: '인터넷 연결을 확인해 주세요.' };
      }
    },
  };
}
