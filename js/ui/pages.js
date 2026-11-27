// 설정 화면과 일괄 생성 화면(M3 예정 안내)

import { h, icon, replace } from '../dom.js';
import { THEMES, SLOTS, ASPECTS, DEFAULT_OPENROUTER_MODELS } from '../settings.js';
import { THEME_INFO } from '../theme.js';
import { fetchEndpointsPricing, perImagePrice } from '../engines/openrouter.js';
import { storageUsage } from '../store.js';
import { fmtUsd } from '../cost.js';
import { toast } from './toast.js';

const SAMPLE = {
  gallery: { bg: '#121212', bars: ['#F0B95A', '#7FD1AE', '#2C2C2C'] },
  cute: { bg: '#FFF7EE', bars: ['#FF8FAB', '#FFE9A8', '#D7F5EE'] },
  clean: { bg: '#F5F6F8', bars: ['#2F5BFF', '#111318', '#E4E6EB'] },
};

let catalogQuery = '';
let showCatalog = false;

export function renderPage(el, ctx) {
  if (ctx.state.view === 'batch') return renderBatch(el, ctx);
  return renderSettings(el, ctx);
}

function renderBatch(el, ctx) {
  replace(el, h('div', { class: 'page-inner' },
    h('div', { class: 'section stub' },
      h('h1', { class: 'page-title' }, '일괄 생성'),
      h('p', { class: 'section-desc' }, '목록·CSV로 수십 장을 한 번에 만드는 화면은 다음 단계(M3)에서 제공합니다. 지금은 작업 화면에서 엔진별 장 수를 정해 여러 장을 만들 수 있습니다.'),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.actions.navigate('work') }, '작업 화면으로'))));
}

function renderSettings(el, ctx) {
  const { state, actions } = ctx;
  const s = state.settings;
  const models = s.engines.openrouter.models;
  const upd = (fn, opts) => actions.updateSettings(fn, opts);

  // 테마
  const themeSection = h('section', { class: 'section', 'aria-labelledby': 'set-theme' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-theme' }, '테마'),
      h('span', { class: 'section-desc' }, '기능과 버튼 위치는 같고 색·글꼴·모서리만 바뀝니다. 바로 적용됩니다.')),
    h('div', { class: 'theme-cards', role: 'radiogroup', 'aria-label': '테마' },
      THEMES.map((t) => h('button', {
        type: 'button', class: 'theme-card', role: 'radio', 'aria-checked': String(s.theme === t),
        onclick: () => actions.setTheme(t),
      },
      h('span', { class: 'theme-card-sample', style: `background:${SAMPLE[t].bg}`, 'aria-hidden': 'true' },
        SAMPLE[t].bars.map((c, i) => h('span', { style: `background:${c};width:${[38, 24, 18][i]}%` }))),
      h('span', { class: 'theme-card-name' }, THEME_INFO[t].name, t === 'clean' ? ' (기본)' : ''),
      h('span', { class: 'theme-card-desc' }, THEME_INFO[t].desc)))));

  // 키
  const keySection = h('section', { class: 'section', 'aria-labelledby': 'set-keys' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-keys' }, 'API 키')),
    h('p', { class: 'section-desc' }, '키는 저장하지 않고 이 탭의 메모리에만 둡니다. 새로 고치면 다시 넣어야 합니다. OpenRouter는 대시보드에서 사용 한도를 건 전용 키를 만들어 쓰는 것을 권합니다. 앱의 비용 계산은 추정치이기 때문입니다.'),
    h('div', null, h('button', { type: 'button', class: 'btn', onclick: () => actions.openKeys() }, icon('lock', 16), '키 입력 창 열기')));

  // OpenRouter 모델
  const move = (i, d) => upd((x) => { const a = x.engines.openrouter.models; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; });
  const rows = models.map((m, i) => {
    const info = ctx.catalogInfo(m.id);
    const caps = info ? [info.params.includes('background') && '투명 배경', info.params.includes('input_references') && '참조 이미지'].filter(Boolean).join(' · ') || '기본' : (state.catalog ? '목록에 없음' : '–');
    return h('tr', null,
      h('td', null, h('input', { type: 'checkbox', checked: m.enabled, 'aria-label': `${m.label} 사용`, onchange: (e) => upd((x) => { x.engines.openrouter.models[i].enabled = e.target.checked; }) })),
      h('td', null, h('input', { class: 'input', value: m.label, 'aria-label': '표시 이름', onchange: (e) => upd((x) => { x.engines.openrouter.models[i].label = e.target.value.trim() || m.id; }) })),
      h('td', null, h('input', { class: 'input', value: m.id, 'aria-label': '모델 ID', spellcheck: 'false', onchange: (e) => upd((x) => { x.engines.openrouter.models[i].id = e.target.value.trim() || m.id; }) })),
      h('td', null, h('select', { class: 'select', 'aria-label': '슬롯', onchange: (e) => upd((x) => { x.engines.openrouter.models[i].slot = e.target.value; }) },
        Object.entries(SLOTS).map(([k, v]) => h('option', { value: k, selected: m.slot === k }, v)))),
      h('td', null, h('input', { class: 'input cost-input num', type: 'number', min: '0', step: '0.001', value: String(m.unitCostUsd), 'aria-label': '장당 예상 비용(달러)',
        onchange: (e) => upd((x) => { x.engines.openrouter.models[i].unitCostUsd = Math.max(0, Number(e.target.value) || 0); }) }),
      m.costIsEstimate ? h('div', { class: 'muted', style: 'font-size:11px' }, '추정') : null),
      h('td', { class: 'muted', style: 'font-size:12px' }, caps),
      h('td', null, h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${m.label} 위로`, disabled: i === 0, onclick: () => move(i, -1) }, icon('up', 16)),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${m.label} 아래로`, disabled: i === models.length - 1, onclick: () => move(i, 1) }, icon('down', 16)),
        h('button', { type: 'button', class: 'icon-btn btn-danger', 'aria-label': `${m.label} 삭제`, onclick: () => upd((x) => { x.engines.openrouter.models.splice(i, 1); }) }, icon('trash', 16)))));
  });

  const catalog = state.catalog;
  const q = catalogQuery.trim().toLowerCase();
  const have = new Set(models.map((m) => m.id));
  const catalogList = (catalog?.models || []).filter((m) => !m.id.endsWith(':free') && (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))).slice(0, 80);

  async function addFromCatalog(m, btn) {
    btn.disabled = true;
    let price = null;
    try { price = perImagePrice(await fetchEndpointsPricing(m.id)); } catch { /* 가격을 못 받으면 기본 추정값 */ }
    upd((x) => x.engines.openrouter.models.push({
      id: m.id, label: m.name.includes(':') ? m.name.split(':').slice(1).join(':').trim() : m.name,
      slot: 'balanced', unitCostUsd: price ?? 0.05, costIsEstimate: price === null, enabled: true,
    }));
    toast(price === null ? `${m.id}를 추가했습니다. 토큰 단위 과금이라 장당 비용은 $0.05로 추정해 두었습니다.` : `${m.id}를 추가했습니다. 장당 $${fmtUsd(price)}.`);
  }

  const catalogBox = showCatalog ? h('div', { class: 'catalog-box' },
    h('div', { class: 'form-row' },
      h('label', { class: 'field', style: 'flex:1' }, 'OpenRouter 이미지 모델 검색',
        h('input', { class: 'input', type: 'search', value: catalogQuery, placeholder: '예: flux, seedream, gpt-image', id: 'catalog-q',
          oninput: (e) => { catalogQuery = e.target.value; renderSettings(el, ctx); const i = el.querySelector('#catalog-q'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); } })),
      h('span', { class: 'section-desc' }, catalog ? `${catalog.models.length}개 · ${new Date(catalog.fetchedAt).toLocaleString('ko-KR')} 기준` : '목록이 없습니다.')),
    h('div', { class: 'catalog-list' },
      catalogList.length ? catalogList.map((m) => h('div', { class: 'catalog-item' },
        h('span', null, m.name), h('code', null, m.id),
        have.has(m.id) ? h('span', { class: 'badge' }, '추가됨') : h('button', { type: 'button', class: 'btn btn-sm', onclick: (e) => addFromCatalog(m, e.currentTarget) }, '추가')))
        : h('div', { class: 'section-desc' }, '맞는 모델이 없습니다.'))) : null;

  const modelSection = h('section', { class: 'section', 'aria-labelledby': 'set-or' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-or' }, 'OpenRouter 모델'),
      h('span', { class: 'section-desc' }, '모델 이름과 가격은 자주 바뀝니다. 장당 예상 비용으로 예산을 막고, 생성 뒤에는 응답의 실제 비용으로 기록합니다.')),
    h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['사용', '표시 이름', '모델 ID', '슬롯', '장당 예상($)', '지원 기능', ''].map((t) => h('th', null, t)))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: '7', class: 'muted' }, '모델이 없습니다. 아래에서 추가해 주세요.')))),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => upd((x) => x.engines.openrouter.models.push({ id: 'author/model', label: '새 모델', slot: 'balanced', unitCostUsd: 0.05, costIsEstimate: true, enabled: false })) }, icon('plus', 14), '직접 추가'),
      h('button', { type: 'button', class: 'btn btn-sm', 'aria-expanded': String(showCatalog), onclick: () => { showCatalog = !showCatalog; if (showCatalog && !state.catalog) actions.refreshCatalog(); renderSettings(el, ctx); } }, showCatalog ? '목록 닫기' : 'OpenRouter에서 목록 불러오기'),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { if (confirm('OpenRouter 모델 목록을 기본값 3개로 되돌릴까요?')) upd((x) => { x.engines.openrouter.models = DEFAULT_OPENROUTER_MODELS.map((m) => ({ ...m })); }); } }, '기본값으로 되돌리기')),
    catalogBox);

  // 무료 모델
  const free = state.catalog?.free || [];
  const freeSection = h('section', { class: 'section', 'aria-labelledby': 'set-free' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-free' }, 'OpenRouter 무료 모델'),
      h('span', { class: 'section-desc' }, '가격이 0인 이미지 모델을 자동으로 찾아 표시합니다. 하루 50회, 분당 20회 한도로 알려져 있습니다. 목록은 하루 동안 보관합니다.')),
    h('div', { class: 'free-list' },
      state.catalogLoading ? h('span', { class: 'muted' }, '확인 중…')
        : state.catalogError ? h('span', { style: 'color:var(--danger)' }, state.catalogError)
          : free.length ? free.map((id) => h('span', null, h('span', { class: 'badge badge-free' }, '무료'), ' ', id))
            : h('span', { class: 'muted' }, '현재 무료 이미지 모델이 없습니다.')),
    h('div', null, h('button', { type: 'button', class: 'btn btn-sm', disabled: state.catalogLoading, onclick: () => actions.refreshCatalog() }, icon('refresh', 14), '새로고침')));

  // 예산·기본값
  const num = (label, value, onchange, attrs = {}) => h('label', { class: 'field' }, label,
    h('input', { class: 'input num', type: 'number', value: String(value), onchange, ...attrs }));
  const budgetSection = h('section', { class: 'section', 'aria-labelledby': 'set-budget' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-budget' }, '예산 한도'),
      h('span', { class: 'section-desc' }, '이번 달 앱 사용 한도에 다다르면 유료 생성 버튼을 막습니다. Google Cloud에는 예산 알림을 따로 설정해 두세요.')),
    h('div', { class: 'form-row' },
      num('OpenRouter 이번 달 한도($)', s.budget.openrouterMonthlyUsd, (e) => upd((x) => { x.budget.openrouterMonthlyUsd = Math.max(0, Number(e.target.value) || 0); }, { rerender: false }), { min: '0', step: '0.5' }),
      num('Gemini 이번 달 한도($)', s.budget.geminiMonthlyUsd, (e) => upd((x) => { x.budget.geminiMonthlyUsd = Math.max(0, Number(e.target.value) || 0); }, { rerender: false }), { min: '0', step: '0.5' })));

  const defaultsSection = h('section', { class: 'section', 'aria-labelledby': 'set-defaults' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-defaults' }, '기본 동작')),
    h('div', { class: 'form-row' },
      h('label', { class: 'field' }, '엔진을 켤 때 기본 장 수',
        h('select', { class: 'select', onchange: (e) => upd((x) => { x.defaults.count = Number(e.target.value); }, { rerender: false }) },
          [1, 2, 3, 4].map((n) => h('option', { value: String(n), selected: s.defaults.count === n }, `${n}장`)))),
      h('label', { class: 'field' }, 'OpenRouter 동시 요청 수',
        h('select', { class: 'select', onchange: (e) => upd((x) => { x.defaults.concurrency.openrouter = Number(e.target.value); }, { rerender: false }) },
          [1, 2, 3, 4].map((n) => h('option', { value: String(n), selected: s.defaults.concurrency.openrouter === n }, `${n}개`)))),
      h('span', { class: 'section-desc' }, `비율은 프리셋을 고를 때 정해집니다(지원 비율: ${ASPECTS.join(', ')}).`)));

  const storageInfo = h('span', { class: 'section-desc' }, '저장 공간 확인 중…');
  storageUsage().then((u) => {
    storageInfo.textContent = u ? `이 사이트가 쓰는 브라우저 저장 공간: 약 ${(u.usage / 1048576).toFixed(1)}MB${u.usage > 500 * 1048576 ? ' · 500MB를 넘었습니다. 세션 비우기를 권합니다.' : ''}` : '저장 공간 정보를 알 수 없습니다.';
  });
  const sessionSection = h('section', { class: 'section', 'aria-labelledby': 'set-session' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-session' }, '현재 세션')),
    h('p', { class: 'section-desc' }, `결과 ${state.results.length}장을 새로 고쳐도 남도록 브라우저(IndexedDB)에 임시 보관합니다. 키는 보관하지 않습니다.`),
    storageInfo,
    h('div', null, h('button', { type: 'button', class: 'btn btn-sm', disabled: !state.results.length, onclick: () => actions.clearSession() }, '세션 비우기')));

  replace(el, h('div', { class: 'page-inner' },
    h('h1', { class: 'page-title' }, '설정'),
    themeSection, keySection, modelSection, freeSection, budgetSection, defaultsSection, sessionSection,
    h('p', { class: 'section-desc' }, 'Gemini·Cloudflare 엔진 설정은 M2, 프리셋 관리는 M3, 이름 규칙은 M4, 설정 백업은 이후 단계에서 추가됩니다.')));
}
