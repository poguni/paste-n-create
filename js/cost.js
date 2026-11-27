// 예상 비용, 사용량 집계, 예산 확인 (순수 함수). PRD F11, 7.7

export const OR_FREE_DAILY_LIMIT = 50;
export const CF_DAILY_NEURONS = 10000;

/** 이번 달 키 'YYYY-MM' (사용자 기기 시간 기준) */
export function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** UTC 기준 날짜 'YYYY-MM-DD' (OpenRouter 무료·Cloudflare 한도는 UTC 0시 초기화) */
export function utcDayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

export function emptyUsage() {
  return { months: {}, orFree: {}, cfNeurons: {} };
}

export function normalizeUsage(u) {
  const out = emptyUsage();
  if (u && typeof u === 'object') {
    for (const k of Object.keys(out)) if (u[k] && typeof u[k] === 'object') out[k] = { ...u[k] };
  }
  return out;
}

export function monthSpend(usage, engine, d = new Date()) {
  return Number(usage.months[monthKey(d)]?.[engine] || 0);
}

export function orFreeToday(usage, d = new Date()) {
  return Number(usage.orFree[utcDayKey(d)] || 0);
}

export function cfNeuronsToday(usage, d = new Date()) {
  return Number(usage.cfNeurons[utcDayKey(d)] || 0);
}

/** 사용량을 더한 새 객체를 돌려줍니다. */
export function addUsage(usage, { engine, usd = 0, free = false, neurons = 0 }, d = new Date()) {
  const u = normalizeUsage(usage);
  if (free && engine === 'openrouter-free') {
    const day = utcDayKey(d);
    u.orFree[day] = (u.orFree[day] || 0) + 1;
  }
  if (neurons > 0) {
    const day = utcDayKey(d);
    u.cfNeurons[day] = (u.cfNeurons[day] || 0) + neurons;
  }
  if (usd > 0) {
    const m = monthKey(d);
    u.months[m] = { ...(u.months[m] || {}) };
    u.months[m][engine] = round6((u.months[m][engine] || 0) + usd);
  }
  return u;
}

const round6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * 선택한 엔진·장 수로 예상 비용을 계산합니다.
 * picks: [{ engine: 'openrouter'|'openrouter-free', unitCostUsd, count }]
 */
export function estimatePicks(picks) {
  let usd = 0;
  let orFree = 0;
  let images = 0;
  let paidImages = 0;
  let hasEstimate = false;
  for (const p of picks) {
    const n = Math.max(0, p.count | 0);
    images += n;
    if (p.engine === 'openrouter-free') orFree += n;
    else {
      paidImages += n;
      usd += (Number(p.unitCostUsd) || 0) * n;
      if (p.costIsEstimate) hasEstimate = true;
    }
  }
  return { usd: round6(usd), orFree, images, paidImages, hasEstimate };
}

/**
 * 예산과 무료 한도를 넘는지 확인합니다. 넘으면 ok:false와 이유(무슨 일 + 다음 행동)를 줍니다.
 * reserved: 아직 끝나지 않은(대기·생성 중) 요청의 예상분 { usd, orFree }. 연달아 누를 때 한도를 넘지 않게 함께 셉니다.
 */
export function checkBudget({ usage, settings, estimate, reserved = { usd: 0, orFree: 0 }, d = new Date() }) {
  const limit = Number(settings.budget.openrouterMonthlyUsd) || 0;
  const spent = monthSpend(usage, 'openrouter', d);
  const committed = spent + (reserved.usd || 0);
  const paid = (estimate.paidImages ?? (estimate.usd > 0 ? 1 : 0)) > 0;
  // 예상 비용이 0으로 잘못 들어간 유료 모델도, 이미 한도에 닿았으면 막습니다.
  if (paid && (committed + estimate.usd > limit + 1e-9 || committed >= limit)) {
    const pending = reserved.usd > 0 ? ` + 진행 중 $${fmtUsd(reserved.usd)}` : '';
    return {
      ok: false,
      reason: `이번 달 OpenRouter 앱 한도($${fmtUsd(limit)})를 넘습니다. 사용 $${fmtUsd(spent)}${pending} + 예상 $${fmtUsd(estimate.usd)}. 장 수를 줄이거나 설정에서 한도를 바꿔 주세요.`,
    };
  }
  const freeUsed = orFreeToday(usage, d) + (reserved.orFree || 0);
  if (estimate.orFree > 0 && freeUsed + estimate.orFree > OR_FREE_DAILY_LIMIT) {
    return {
      ok: false,
      reason: `OpenRouter 무료 모델 오늘 한도(${OR_FREE_DAILY_LIMIT}회)를 넘습니다. 남은 횟수 ${Math.max(0, OR_FREE_DAILY_LIMIT - freeUsed)}회(진행 중 포함). 한국 시간 오전 9시에 초기화됩니다.`,
    };
  }
  return { ok: true, reason: '' };
}

/** 대기·생성 중인 결과의 예상분 */
export function reservedOf(results) {
  let usd = 0;
  let orFree = 0;
  for (const r of results) {
    if (r.status !== 'queued' && r.status !== 'running') continue;
    if (r.engine === 'openrouter-free') orFree += 1;
    else usd += Number(r.unitCostUsd) || 0;
  }
  return { usd: round6(usd), orFree };
}

/** 금액 표시: 0.1 이상은 소수 2자리, 그보다 작으면 3자리 */
export function fmtUsd(n) {
  const v = Number(n) || 0;
  if (v === 0) return '0.00';
  return v >= 0.1 ? v.toFixed(2) : v.toFixed(3);
}
