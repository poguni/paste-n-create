// 앱 헤더: 앱 이름, 주 메뉴, 사용량 4종, 키 상태, 테마 빠른 전환 (DESIGN.md 6.1)

import { h, icon, replace } from '../dom.js';
import { monthSpend, orFreeToday, cfNeuronsToday, OR_FREE_DAILY_LIMIT, CF_DAILY_NEURONS, fmtUsd } from '../cost.js';
import { THEME_INFO, currentTheme, nextTheme } from '../theme.js';
import { KEY_ENGINES } from '../keys.js';

const NAV = [
  { id: 'work', label: '작업', icon: 'image' },
  { id: 'batch', label: '일괄 생성', icon: 'grid' },
  { id: 'settings', label: '설정', icon: 'settings' },
];

/** 이번 세션(화면에 있는 결과)에서 쓴 금액 */
function sessionSpend(results, engine) {
  return results.reduce((n, r) => n + (r.engine === engine && r.costUsd > 0 ? r.costUsd : 0), 0);
}

function meter({ label, short, value, ratio, kind, detail = '' }) {
  const shown = currentTheme() === 'clean' ? label : short;
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  const warn = ratio >= 0.8;
  return h('div', { class: 'meter', dataset: { kind }, 'data-warn': warn, style: `--p:${pct}%`, role: 'group', title: detail || null, 'aria-label': `${label} ${value}${detail ? `, ${detail}` : ''}${warn ? ', 곧 한도' : ''}` },
    h('span', { class: 'meter-donut', 'aria-hidden': 'true' }),
    h('span', { class: 'meter-top' },
      h('span', { class: 'meter-label' }, shown),
      h('span', { class: 'meter-value' }, value, warn ? h('span', { class: 'meter-warn' }, ' 곧 한도') : null)),
    h('span', { class: 'meter-bar', 'aria-hidden': 'true' }, h('span')));
}

export function renderHeader(el, ctx) {
  const { state, actions, keys } = ctx;
  const u = state.usage;
  const b = state.settings.budget;
  const or = monthSpend(u, 'openrouter');
  const gm = monthSpend(u, 'gemini');
  const cf = cfNeuronsToday(u);
  const orFree = orFreeToday(u);
  const theme = currentTheme();
  const n = KEY_ENGINES.filter((k) => keys.hasKey(k)).length;

  replace(el,
    h('div', { class: 'brand' },
      h('span', { class: 'brand-logo', 'aria-hidden': 'true' }, h('span'), h('span')),
      h('span', { class: 'brand-text' },
        h('span', { class: 'brand-name' }, '이미지 작업실'),
        h('span', { class: 'brand-sub' }, theme === 'clean' ? `/ ${NAV.find((x) => x.id === state.view).label}` : 'Paste n Create'))),
    h('nav', { class: 'mainnav', 'aria-label': '주 메뉴' },
      h('span', { class: 'rail-logo', 'aria-hidden': 'true' }, '이'),
      NAV.map((item) => h('a', {
        href: `#${item.id}`, class: 'nav-item', dataset: { nav: item.id },
        'aria-current': state.view === item.id ? 'page' : false,
        title: item.label,
        onclick: (e) => { e.preventDefault(); actions.navigate(item.id); },
      }, icon(item.icon, 20), h('span', { class: 'nav-label' }, item.label)))),
    h('div', { class: 'header-right' },
      h('div', { class: 'meters' },
        meter({ label: 'OpenRouter 이번 달', short: 'OpenRouter', value: `$${fmtUsd(or)} / $${fmtUsd(b.openrouterMonthlyUsd)}`, ratio: b.openrouterMonthlyUsd ? or / b.openrouterMonthlyUsd : 0, kind: 'paid', detail: `이번 세션 $${fmtUsd(sessionSpend(state.results, 'openrouter'))}` }),
        meter({ label: 'Gemini 이번 달', short: 'Gemini', value: `$${fmtUsd(gm)} / $${fmtUsd(b.geminiMonthlyUsd)}`, ratio: b.geminiMonthlyUsd ? gm / b.geminiMonthlyUsd : 0, kind: 'paid', detail: `이번 세션 $${fmtUsd(sessionSpend(state.results, 'gemini'))} · 장당 가격표 기준 추정` }),
        meter({ label: 'Cloudflare 오늘', short: 'Cloudflare 오늘', value: `${Math.round((cf / CF_DAILY_NEURONS) * 100)}%`, ratio: cf / CF_DAILY_NEURONS, kind: 'free', detail: `약 ${Math.round(cf).toLocaleString('en-US')} / ${CF_DAILY_NEURONS.toLocaleString('en-US')}뉴런 · 남은 양 약 ${Math.max(0, CF_DAILY_NEURONS - Math.round(cf)).toLocaleString('en-US')}뉴런 · 한국 시간 오전 9시 초기화 · 대시보드 실제 값과 다를 수 있음` }),
        meter({ label: 'OR 무료 오늘', short: 'OR 무료', value: `${orFree} / ${OR_FREE_DAILY_LIMIT}회`, ratio: orFree / OR_FREE_DAILY_LIMIT, kind: 'free' })),
      h('button', {
        class: 'icon-btn key-btn', type: 'button', dataset: { state: n ? 'some' : 'none' },
        'aria-label': `API 키 입력 (입력된 키 ${n}개 / 3개)`, onclick: () => actions.openKeys(),
      }, icon('lock', 16), h('span', { class: 'num', 'aria-hidden': 'true' }, `키 ${n}/3`)),
      h('button', {
        class: 'icon-btn theme-btn', type: 'button',
        'aria-label': `테마 바꾸기 (지금: ${THEME_INFO[theme].name}, 다음: ${THEME_INFO[nextTheme()].name})`,
        title: `테마: ${THEME_INFO[theme].name}`,
        onclick: () => actions.setTheme(nextTheme()),
      }, icon('palette', 16))));
}
