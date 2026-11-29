// 예상 비용, 사용량 집계, 예산 확인 (순수 함수). PRD F11, 7.7

export const OR_FREE_DAILY_LIMIT = 50;
export const CF_DAILY_NEURONS = 10000;

/** 무료 엔진(금액 0). OpenRouter 무료 모델, Cloudflare(하루 무료 뉴런 안), Flow·가져온 이미지(앱이 호출하지 않음) */
export const FREE_ENGINES = Object.freeze(['openrouter-free', 'cloudflare', 'flow', 'import']);
export const isFreeEngine = (engine) => FREE_ENGINES.includes(engine);

/** 월 예산이 있는 유료 엔진: [엔진, 설정 키, 표시 이름] */
const PAID_ENGINES = [['openrouter', 'openrouterMonthlyUsd', 'OpenRouter'], ['gemini', 'geminiMonthlyUsd', 'Gemini']];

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
/** 예산 계산용 엔진: Gemini 배치는 Gemini 예산을 함께 씁니다. */
export const budgetEngine = (engine) => (engine === 'gemini-batch' ? 'gemini' : engine);
const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

/**
 * 선택한 엔진·장 수로 예상 비용을 계산합니다.
 * picks: [{ engine: 'openrouter'|'openrouter-free'|'gemini'|'cloudflare', unitCostUsd, neuronsPerImage, costIsEstimate, count }]
 */
export function estimatePicks(picks) {
  const byEngine = { openrouter: 0, gemini: 0 };
  const paidByEngine = { openrouter: 0, gemini: 0 };
  let orFree = 0;
  let cfNeurons = 0;
  let images = 0;
  let hasEstimate = false;
  for (const p of picks) {
    const n = Math.max(0, p.count | 0);
    images += n;
    if (p.engine === 'openrouter-free') orFree += n;
    else if (p.engine === 'cloudflare') cfNeurons += (Number(p.neuronsPerImage) || 0) * n;
    else if (budgetEngine(p.engine) in byEngine) {
      const e = budgetEngine(p.engine);
      paidByEngine[e] += n;
      byEngine[e] += (Number(p.unitCostUsd) || 0) * n;
      if (p.costIsEstimate) hasEstimate = true;
    }
  }
  for (const k of Object.keys(byEngine)) byEngine[k] = round6(byEngine[k]);
  return {
    usd: round6(byEngine.openrouter + byEngine.gemini),
    byEngine,
    paidByEngine,
    orFree,
    cfNeurons: Math.round(cfNeurons),
    images,
    paidImages: paidByEngine.openrouter + paidByEngine.gemini,
    hasEstimate,
  };
}

/**
 * 예산과 무료 한도를 넘는지 확인합니다. 넘으면 ok:false와 이유(무슨 일 + 다음 행동)를 줍니다.
 * reserved: 아직 끝나지 않은(대기·생성 중) 요청의 예상분(reservedOf). 연달아 누를 때 한도를 넘지 않게 함께 셉니다.
 */
export function checkBudget({ usage, settings, estimate, reserved = {}, d = new Date() }) {
  // byEngine이 없는 예전 형태({ usd, orFree })는 OpenRouter 금액으로 봅니다.
  const estBy = estimate.byEngine || { openrouter: estimate.usd || 0 };
  const paidBy = estimate.paidByEngine || { openrouter: estimate.paidImages ?? (estimate.usd > 0 ? 1 : 0) };
  const resBy = reserved.byEngine || { openrouter: reserved.usd || 0 };
  for (const [engine, key, name] of PAID_ENGINES) {
    if (!(paidBy[engine] > 0)) continue;
    const limit = Number(settings.budget[key]) || 0;
    const spent = monthSpend(usage, engine, d);
    const pendingUsd = resBy[engine] || 0;
    const committed = spent + pendingUsd;
    const est = estBy[engine] || 0;
    // 예상 비용이 0으로 잘못 들어간 유료 모델도, 이미 한도에 닿았으면 막습니다.
    if (committed + est > limit + 1e-9 || committed >= limit) {
      const pending = pendingUsd > 0 ? ` + 진행 중 $${fmtUsd(pendingUsd)}` : '';
      return {
        ok: false,
        reason: `이번 달 ${name} 앱 한도($${fmtUsd(limit)})를 넘습니다. 사용 $${fmtUsd(spent)}${pending} + 예상 $${fmtUsd(est)}. 장 수를 줄이거나 설정에서 한도를 바꿔 주세요.`,
      };
    }
  }
  const freeUsed = orFreeToday(usage, d) + (reserved.orFree || 0);
  if (estimate.orFree > 0 && freeUsed + estimate.orFree > OR_FREE_DAILY_LIMIT) {
    return {
      ok: false,
      reason: `OpenRouter 무료 모델 오늘 한도(${OR_FREE_DAILY_LIMIT}회)를 넘습니다. 남은 횟수 ${Math.max(0, OR_FREE_DAILY_LIMIT - freeUsed)}회(진행 중 포함). 한국 시간 오전 9시에 초기화됩니다.`,
    };
  }
  const cfUsed = cfNeuronsToday(usage, d) + (reserved.cfNeurons || 0);
  if (estimate.cfNeurons > 0 && cfUsed + estimate.cfNeurons > CF_DAILY_NEURONS) {
    return {
      ok: false,
      reason: `Cloudflare 오늘 무료 한도(약 ${fmtInt(CF_DAILY_NEURONS)}뉴런)를 넘습니다. 남은 양 약 ${fmtInt(Math.max(0, CF_DAILY_NEURONS - cfUsed))}뉴런(진행 중 포함), 이번 예상 ${fmtInt(estimate.cfNeurons)}뉴런. 장 수를 줄이거나 한국 시간 오전 9시 초기화 뒤에 다시 해 주세요.`,
    };
  }
  return { ok: true, reason: '' };
}

/** 대기·생성 중인 결과의 예상분 */
export function reservedOf(results) {
  const byEngine = { openrouter: 0, gemini: 0 };
  let orFree = 0;
  let cfNeurons = 0;
  for (const r of results) {
    if (r.status !== 'queued' && r.status !== 'running') continue;
    if (r.settled) continue; // 이미 사용량에 기록됨(이미지 저장 중)
    if (r.engine === 'openrouter-free') orFree += 1;
    else if (r.engine === 'cloudflare') cfNeurons += Number(r.neuronsPerImage) || 0;
    else if (budgetEngine(r.engine) in byEngine) byEngine[budgetEngine(r.engine)] += Number(r.unitCostUsd) || 0;
  }
  for (const k of Object.keys(byEngine)) byEngine[k] = round6(byEngine[k]);
  return { usd: round6(byEngine.openrouter + byEngine.gemini), byEngine, orFree, cfNeurons };
}

/**
 * 일괄 생성 시작 전 확인 문구(PRD F4): 엔진별 요청 장 수, 예상 비용, 무료 한도로 감당할 수 있는 장 수.
 * picks: planPicks 결과 [{ engine, label, count, unitCostUsd, neuronsPerImage }]
 */
export function capacityLines({ usage, settings, picks, reserved = {}, d = new Date() }) {
  const lines = [];
  const cf = picks.filter((p) => p.engine === 'cloudflare');
  if (cf.length) {
    const left = Math.max(0, CF_DAILY_NEURONS - cfNeuronsToday(usage, d) - (reserved.cfNeurons || 0));
    const need = cf.reduce((n, p) => n + p.count * (Number(p.neuronsPerImage) || 0), 0);
    const per = need / Math.max(1, cf.reduce((n, p) => n + p.count, 0));
    const can = per > 0 ? Math.floor(left / per) : 0;
    const req = cf.reduce((n, p) => n + p.count, 0);
    lines.push({ ok: can >= req, text: `Cloudflare 오늘 남은 한도로 약 ${fmtInt(can)}장 가능 · ${fmtInt(req)}장 요청` });
  }
  const free = picks.filter((p) => p.engine === 'openrouter-free');
  if (free.length) {
    const left = Math.max(0, OR_FREE_DAILY_LIMIT - orFreeToday(usage, d) - (reserved.orFree || 0));
    const req = free.reduce((n, p) => n + p.count, 0);
    lines.push({ ok: left >= req, text: `OpenRouter 무료 오늘 ${left}회 남음 · ${req}장 요청` });
  }
  for (const [engine, key, name] of PAID_ENGINES) {
    const ps = picks.filter((p) => budgetEngine(p.engine) === engine);
    if (!ps.length) continue;
    const usd = ps.reduce((n, p) => n + p.count * (Number(p.unitCostUsd) || 0), 0);
    const left = Math.max(0, (Number(settings.budget[key]) || 0) - monthSpend(usage, engine, d) - (reserved.byEngine?.[engine] || 0));
    lines.push({ ok: usd <= left + 1e-9, text: `${name} 예상 $${fmtUsd(usd)} · 이번 달 남은 앱 한도 $${fmtUsd(left)}` });
  }
  return lines;
}

/** 금액 표시: 0.1 이상은 소수 2자리, 그보다 작으면 3자리 */
export function fmtUsd(n) {
  const v = Number(n) || 0;
  if (v === 0) return '0.00';
  return v >= 0.1 ? v.toFixed(2) : v.toFixed(3);
}
