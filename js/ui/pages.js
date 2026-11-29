// 설정 화면 (일괄 생성은 작업 화면과 같은 3단 구조라 prompt.js·queue.js가 그립니다)

import { h, icon, replace } from '../dom.js';
import { THEMES, SLOTS, ASPECTS, DEFAULT_OPENROUTER_MODELS, DEFAULT_GEMINI_MODELS, DEFAULT_CLOUDFLARE_MODELS, normalizeWorkerUrl } from '../settings.js';
import { THEME_INFO } from '../theme.js';
import { fetchEndpointsPricing, perImagePrice } from '../engines/openrouter.js';
import { storageUsage } from '../store.js';
import { fmtUsd, CF_DAILY_NEURONS } from '../cost.js';
import { toast } from './toast.js';
import { FLOW_URL } from '../flow.js';

/** 단축키 목록(작업·일괄 생성 화면) */
const SHORTCUTS = [
  ['Ctrl+Enter', '생성하기(일괄 생성 화면에서는 시작)'],
  ['/', '프롬프트 입력칸으로 이동'],
  ['Ctrl+V', '복사한 이미지 붙여 넣기(기다리는 Flow 카드를 채우거나 새 카드로)'],
  ['화살표', '결과 카드 사이 이동'],
  ['Enter', '고른 카드 확대'],
  ['Space', '카드 고르기(오른쪽 패널에 표시)'],
  ['S', '★ 표시·해제'],
  ['B', '배경 제거'],
  ['D', '내려받기'],
  ['Delete', '카드 삭제'],
  ['Esc', '대화상자·확대 보기 닫기'],
];

/** Google Flow 연계 (PRD F6): 폴더 감시 연결과 사용 순서 */
function flowSection(ctx) {
  const { state, actions } = ctx;
  const f = state.flowFolder;
  const status = !ctx.canPickFolder() ? '이 브라우저는 폴더 감시를 지원하지 않습니다. Chrome이나 Edge에서 쓰거나 끌어다 놓기·Ctrl+V로 가져오세요.'
    : !f ? '연결한 폴더가 없습니다.'
      : state.flowWatching ? `"${f.name}" 폴더를 지켜보는 중입니다. 새로 생기는 PNG·JPG·WebP 이미지를 가져옵니다.`
        : `"${f.name}" 폴더를 기억하고 있습니다. 새로 고친 뒤에는 [감시 시작]을 눌러 읽기 권한을 다시 허용해 주세요.`;
  return h('section', { class: 'section', 'aria-labelledby': 'set-flow' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-flow' }, 'Google Flow 연계'),
      h('span', { class: 'section-desc' }, '앱은 Flow를 조작하지 않습니다. 프롬프트를 복사해 Flow를 열고, 내려받은 이미지를 가져오기만 합니다. 무료 계정은 하루에 만들 수 있는 장 수가 정해져 있습니다.')),
    h('ol', { class: 'steps' },
      h('li', null, '다운로드 폴더 안에 ', h('b', null, 'flow'), ' 같은 하위 폴더를 만듭니다. 다운로드 폴더 자체는 브라우저가 연결을 막을 수 있습니다.'),
      h('li', null, 'Chrome 설정 > 다운로드에서 위치를 그 폴더로 바꾸거나 "다운로드 전에 각 파일의 저장 위치 확인"을 켭니다.'),
      h('li', null, '아래 [폴더 연결]로 그 폴더를 고릅니다.'),
      h('li', null, '작업 화면에서 [Flow로 보내기] → Flow 입력칸에 Ctrl+V → 만든 이미지를 내려받으면 기다리는 카드가 채워집니다.')),
    h('p', { class: 'section-desc', 'aria-live': 'polite' }, status),
    ctx.canPickFolder() ? h('div', { class: 'form-row' },
      !f ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.connectFlowFolder() }, icon('folder', 14), '폴더 연결')
        : [
          state.flowWatching
            ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.stopFlowWatch() }, '감시 멈추기')
            : h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.resumeFlowWatch() }, '감시 시작'),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.connectFlowFolder() }, '폴더 바꾸기'),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.disconnectFlowFolder() }, '연결 끊기'),
        ],
      h('a', { class: 'link-btn', href: FLOW_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Flow 열기')) : null);
}

function shortcutSection() {
  return h('section', { class: 'section', 'aria-labelledby': 'set-keys-help' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-keys-help' }, '단축키'),
      h('span', { class: 'section-desc' }, '글자를 입력하는 칸 밖에서 동작합니다. 카드 단축키는 결과 카드에 초점이 있을 때 씁니다.')),
    h('dl', { class: 'kbd-list' }, SHORTCUTS.map(([k, d]) => [h('dt', null, h('kbd', null, k)), h('dd', null, d)])));
}

const SAMPLE = {
  gallery: { bg: '#121212', bars: ['#F0B95A', '#7FD1AE', '#2C2C2C'] },
  cute: { bg: '#FFF7EE', bars: ['#FF8FAB', '#FFE9A8', '#D7F5EE'] },
  clean: { bg: '#F5F6F8', bars: ['#2F5BFF', '#111318', '#E4E6EB'] },
};

let catalogQuery = '';
let showCatalog = false;
let geminiList = null; // Gemini 키로 불러온 이미지 모델 [{ id, label }]
let geminiLoading = false;
let workerCode = ''; // worker/cf-image-proxy.js 내용(코드 보기를 열 때 불러옴)

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('클립보드에 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인해 주세요.', { kind: 'error' });
  }
}

async function loadWorkerCode() {
  if (workerCode) return workerCode;
  const res = await fetch('worker/cf-image-proxy.js', { cache: 'no-cache' });
  if (!res.ok) throw new Error(String(res.status));
  workerCode = await res.text();
  return workerCode;
}

/** 공통 모델 표의 행 버튼(위·아래·삭제) */
function rowActions(list, i, label, upd, path) {
  const move = (d) => upd((x) => { const a = path(x); const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; });
  return h('div', { class: 'row-actions' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${label} 위로`, disabled: i === 0, onclick: () => move(-1) }, icon('up', 16)),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${label} 아래로`, disabled: i === list.length - 1, onclick: () => move(1) }, icon('down', 16)),
    h('button', { type: 'button', class: 'icon-btn btn-danger', 'aria-label': `${label} 삭제`, onclick: () => upd((x) => { path(x).splice(i, 1); }) }, icon('trash', 16)));
}

function geminiSection(ctx, upd) {
  const { state, actions } = ctx;
  const models = state.settings.engines.gemini.models;
  const path = (x) => x.engines.gemini.models;
  const rows = models.map((m, i) => h('tr', null,
    h('td', null, h('input', { type: 'checkbox', checked: m.enabled, 'aria-label': `${m.label} 사용`, onchange: (e) => upd((x) => { path(x)[i].enabled = e.target.checked; }) })),
    h('td', null, h('input', { class: 'input', value: m.label, 'aria-label': '표시 이름', onchange: (e) => upd((x) => { path(x)[i].label = e.target.value.trim() || m.id; }) })),
    h('td', null, h('input', { class: 'input', value: m.id, 'aria-label': '모델 ID', spellcheck: 'false', onchange: (e) => upd((x) => { path(x)[i].id = e.target.value.trim().replace(/^models\//, '') || m.id; }) })),
    h('td', null, h('input', { class: 'input cost-input num', type: 'number', min: '0', step: '0.001', value: String(m.unitCostUsd), 'aria-label': '장당 비용(달러)',
      onchange: (e) => upd((x) => { path(x)[i].unitCostUsd = Math.max(0, Number(e.target.value) || 0); }) })),
    h('td', null, rowActions(models, i, m.label, upd, path))));

  const have = new Set(models.map((m) => m.id));
  const listBox = geminiList ? h('div', { class: 'catalog-box' },
    h('div', { class: 'section-desc' }, `이 키로 쓸 수 있는 이미지 모델 ${geminiList.length}개`),
    h('div', { class: 'catalog-list' },
      geminiList.length ? geminiList.map((m) => h('div', { class: 'catalog-item' },
        h('span', null, m.label), h('code', null, m.id),
        have.has(m.id) ? h('span', { class: 'badge' }, '추가됨') : h('button', {
          type: 'button', class: 'btn btn-sm',
          onclick: () => { upd((x) => path(x).push({ id: m.id, label: m.label, unitCostUsd: 0.039, enabled: true })); toast(`${m.id}을(를) 추가했습니다. 장당 비용은 $0.039로 넣어 두었으니 가격표를 보고 고쳐 주세요.`); },
        }, '추가')))
        : h('div', { class: 'section-desc' }, '이미지 모델이 없습니다. 키의 프로젝트에서 Gemini API가 켜져 있는지 확인해 주세요.'))) : null;

  return h('section', { class: 'section', 'aria-labelledby': 'set-gemini' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-gemini' }, 'Gemini 모델'),
      h('span', { class: 'section-desc' }, '이미지 모델은 무료 등급이 없어 결제가 연결된 키가 필요합니다. 비용은 장당 가격표 기준으로 기록합니다(추정). Gemini 2.5 Flash Image는 2027-03-15에 종료될 예정입니다.')),
    h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['사용', '표시 이름', '모델 ID', '장당($)', ''].map((t) => h('th', null, t)))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: '5', class: 'muted' }, '모델이 없습니다. 아래에서 추가해 주세요.')))),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => upd((x) => path(x).push({ id: 'gemini-model-id', label: '새 모델', unitCostUsd: 0.039, enabled: false })) }, icon('plus', 14), '직접 추가'),
      h('button', {
        type: 'button', class: 'btn btn-sm', disabled: geminiLoading,
        onclick: async () => {
          geminiLoading = true; upd(() => {});
          const list = await actions.listGeminiModels();
          geminiLoading = false;
          if (list) geminiList = list;
          upd(() => {});
        },
      }, geminiLoading ? '불러오는 중…' : 'Gemini에서 모델 ID 확인'),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { if (confirm('Gemini 모델 목록을 기본값으로 되돌릴까요?')) upd((x) => { x.engines.gemini.models = DEFAULT_GEMINI_MODELS.map((m) => ({ ...m })); }); } }, '기본값으로 되돌리기')),
    listBox);
}

function cloudflareSection(ctx, upd) {
  const { state, actions } = ctx;
  const cf = state.settings.engines.cloudflare;
  const models = cf.models;
  const path = (x) => x.engines.cloudflare.models;
  const origin = location.origin;
  const rows = models.map((m, i) => h('tr', null,
    h('td', null, h('input', { type: 'checkbox', checked: m.enabled, 'aria-label': `${m.label} 사용`, onchange: (e) => upd((x) => { path(x)[i].enabled = e.target.checked; }) })),
    h('td', null, h('input', { class: 'input', value: m.label, 'aria-label': '표시 이름', onchange: (e) => upd((x) => { path(x)[i].label = e.target.value.trim() || m.id; }) })),
    h('td', null, h('input', { class: 'input', value: m.id, 'aria-label': '모델 ID', spellcheck: 'false', onchange: (e) => upd((x) => { path(x)[i].id = e.target.value.trim() || m.id; }) })),
    h('td', null, h('input', { class: 'input cost-input num', type: 'number', min: '0', step: '1', value: String(m.neuronsPerImage), 'aria-label': '장당 뉴런(추정)',
      onchange: (e) => upd((x) => { path(x)[i].neuronsPerImage = Math.max(0, Math.round(Number(e.target.value) || 0)); }) })),
    h('td', null, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: m.squareOnly, onchange: (e) => upd((x) => { path(x)[i].squareOnly = e.target.checked; }) }), '정사각형만')),
    h('td', null, rowActions(models, i, m.label, upd, path))));

  const codePre = h('pre', { class: 'code-box', tabindex: '0', 'aria-label': 'Worker 코드' }, '불러오는 중…');
  const details = h('details', { class: 'guide-code', ontoggle: async (e) => {
    if (!e.currentTarget.open) return;
    try { codePre.textContent = await loadWorkerCode(); } catch { codePre.textContent = '코드를 불러오지 못했습니다. 저장소의 worker/cf-image-proxy.js 파일을 열어 복사해 주세요.'; }
  } }, h('summary', null, 'Worker 코드 보기'), codePre);

  const step = (...c) => h('li', null, ...c);
  const guide = h('ol', { class: 'guide' },
    step('Cloudflare 대시보드 → ', h('b', null, 'Workers & Pages'), ' → 만들기 → Worker(Hello World)로 새 Worker를 만듭니다.'),
    step('편집 화면에 아래 코드를 붙여 넣고 배포합니다. ',
      h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => {
        try { await copyText(await loadWorkerCode(), 'Worker 코드를 복사했습니다.'); } catch { toast('코드를 불러오지 못했습니다. 저장소의 worker/cf-image-proxy.js 파일을 열어 복사해 주세요.', { kind: 'error' }); }
      } }, icon('copy', 14), '코드 복사')),
    step('Worker 설정 → 바인딩 → ', h('b', null, 'Workers AI'), '를 추가하고 변수 이름을 ', h('code', null, 'AI'), '로 합니다.'),
    step('Worker 설정 → 변수와 비밀에 두 값을 넣습니다.',
      h('ul', null,
        h('li', null, h('code', null, 'APP_TOKEN'), ': 앱 접속용 비밀번호. 반드시 "비밀(Secret)"로 저장합니다. 길고 짐작하기 어려운 값으로 만드세요.'),
        h('li', null, h('code', null, 'ALLOWED_ORIGINS'), ': 이 앱 주소. 지금 주소는 ', h('code', null, origin), ' ',
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => copyText(origin, '앱 주소를 복사했습니다.') }, icon('copy', 14), '복사'),
          ' (여러 개면 쉼표로 구분. 예: GitHub Pages 주소와 http://localhost:8000)'))),
    step('Worker 주소(', h('code', null, 'https://이름.계정.workers.dev'), ')를 아래 칸에 넣고, 키 입력 창에 APP_TOKEN 값을 넣어 [연결 확인]을 누릅니다.'));

  const urlInput = h('input', {
    class: 'input', type: 'url', value: cf.workerUrl, placeholder: 'https://pnc-image.이름.workers.dev', spellcheck: 'false', id: 'cf-url', 'aria-describedby': 'cf-url-note',
    onchange: (e) => {
      const raw = e.target.value.trim();
      const v = normalizeWorkerUrl(raw);
      if (raw && !v) { toast('Worker 주소는 https://로 시작해야 합니다(내 컴퓨터는 http://localhost 허용). 주소 뒤의 ?나 #은 빼 주세요.', { kind: 'error' }); return; }
      upd((x) => { x.engines.cloudflare.workerUrl = v; });
    },
  });

  return h('section', { class: 'section', 'aria-labelledby': 'set-cf' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-cf' }, 'Cloudflare Workers AI'),
      h('span', { class: 'section-desc' }, `무료 플랜은 하루 ${CF_DAILY_NEURONS.toLocaleString('en-US')}뉴런(한국 시간 오전 9시 초기화)까지 쓸 수 있고, 넘으면 요청이 실패할 뿐 요금은 나가지 않습니다. 브라우저에서 바로 부를 수 없어 내 계정에 작은 Worker(중계 서버)를 하나 만들어 씁니다.`)),
    guide, details,
    h('div', { class: 'form-row' },
      h('label', { class: 'field', style: 'flex:1', for: 'cf-url' }, 'Worker 주소(비밀 아님, 설정에 저장)', urlInput),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.openKeys({ focus: 'cloudflare' }) }, icon('lock', 14), '토큰 넣고 연결 확인')),
    h('p', { class: 'section-desc', id: 'cf-url-note' }, 'APP_TOKEN은 키와 같이 저장하지 않고 이 탭의 메모리에만 둡니다. 뉴런은 가격표 계산식으로 추정하므로 대시보드의 실제 사용량과 다를 수 있습니다.'),
    h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['사용', '표시 이름', '모델 ID', '장당 뉴런', '비율', ''].map((t) => h('th', null, t)))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: '6', class: 'muted' }, '모델이 없습니다.')))),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => upd((x) => path(x).push({ id: '@cf/black-forest-labs/', label: '새 모델', neuronsPerImage: 100, squareOnly: false, enabled: false })) }, icon('plus', 14), '직접 추가'),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { if (confirm('Cloudflare 모델 목록을 기본값으로 되돌릴까요?')) upd((x) => { x.engines.cloudflare.models = DEFAULT_CLOUDFLARE_MODELS.map((m) => ({ ...m })); }); } }, '기본값으로 되돌리기')));
}

export function renderPage(el, ctx) {
  return renderSettings(el, ctx);
}

function presetSection(ctx) {
  const { state, actions } = ctx;
  const list = state.presets;
  const rows = list.map((p, i) => h('tr', null,
    h('td', null, h('span', { class: 'preset-dot', style: `background:${p.swatch[1]}`, 'aria-hidden': 'true' })),
    h('td', null, h('b', null, p.name), p.summary ? h('div', { class: 'muted', style: 'font-size:12px' }, p.summary) : null),
    h('td', { class: 'num' }, p.aspect),
    h('td', { class: 'muted preset-tpl', title: p.template }, p.template),
    h('td', null, h('div', { class: 'row-actions' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${p.name} 편집`, onclick: () => actions.editPreset(p.id) }, icon('edit', 16)),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${p.name} 복제`, onclick: () => actions.duplicatePreset(p.id) }, icon('copy', 16)),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${p.name} 위로`, disabled: i === 0, onclick: () => actions.movePreset(p.id, -1) }, icon('up', 16)),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${p.name} 아래로`, disabled: i === list.length - 1, onclick: () => actions.movePreset(p.id, 1) }, icon('down', 16)),
      h('button', { type: 'button', class: 'icon-btn btn-danger', 'aria-label': `${p.name} 삭제`, disabled: list.length <= 1, onclick: () => actions.deletePreset(p.id) }, icon('trash', 16))))));
  return h('section', { class: 'section', 'aria-labelledby': 'set-presets' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title', id: 'set-presets' }, `프리셋 · ${list.length}개`),
      h('span', { class: 'section-desc' }, '프리셋은 영어 템플릿({subject} 자리에 대상)과 권장 비율·배경 제거 기본값의 묶음입니다. 고치면 이 브라우저에 저장합니다.')),
    h('div', { class: 'table-scroll' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, ['', '이름', '비율', '템플릿', ''].map((t) => h('th', null, t)))),
      h('tbody', null, rows))),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.editPreset() }, icon('plus', 14), '새 프리셋'),
      h('button', { type: 'button', class: 'btn btn-sm', disabled: !state.settings.presets, onclick: () => actions.resetPresets() }, '기본값으로 되돌리기')));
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
    toast(price === null ? `${m.id}을(를) 추가했습니다. 토큰 단위 과금이라 장당 비용은 $0.05로 추정해 두었습니다.` : `${m.id}을(를) 추가했습니다. 장당 $${fmtUsd(price)}.`);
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
    h('div', null, h('button', { type: 'button', class: 'btn btn-sm', disabled: state.catalogLoading, onclick: () => actions.refreshCatalog() }, icon('refresh', 14), '새로 고침')));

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
      [['openrouter', 'OpenRouter'], ['gemini', 'Gemini'], ['cloudflare', 'Cloudflare']].map(([k, name]) => h('label', { class: 'field' }, `${name} 동시 요청 수`,
        h('select', { class: 'select', onchange: (e) => upd((x) => { x.defaults.concurrency[k] = Number(e.target.value); }, { rerender: false }) },
          [1, 2, 3, 4].map((n) => h('option', { value: String(n), selected: s.defaults.concurrency[k] === n }, `${n}개`))))),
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
    themeSection, keySection, modelSection, freeSection, geminiSection(ctx, upd), cloudflareSection(ctx, upd), flowSection(ctx), presetSection(ctx), budgetSection, defaultsSection, shortcutSection(), sessionSection,
    h('p', { class: 'section-desc' }, '이름 규칙과 내보내기 설정은 작업 화면 오른쪽 패널의 [내보내기] 탭에서 바꿉니다.')));
}
