// 오른쪽 인스펙터 (DESIGN.md 6.6). M1: 미리보기, 정보, 프롬프트, 다시 생성·다운로드.
// 배경 제거·크기·형식·이름 규칙·파비콘·ZIP·폴더 저장은 M4에서 이 자리에 들어갑니다.

import { h, icon, replace } from '../dom.js';
import { copy } from '../theme.js';
import { fmtUsd, isFreeEngine } from '../cost.js';

export function renderInspector(el, ctx) {
  const { state, actions } = ctx;
  const r = ctx.getResult(state.currentId);
  const starred = state.results.filter((x) => x.starred).length;

  const tabs = h('div', { class: 'insp-tabs', role: 'tablist', 'aria-label': '선택 이미지 작업' },
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'true' }, '정보'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-disabled': 'true', title: '다음 단계(M4)에서 제공합니다.' }, '후처리'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-disabled': 'true', title: '다음 단계(M4)에서 제공합니다.' }, '내보내기'),
    h('span', { class: 'insp-tabs-count num' }, `★ ${starred}`));

  const head = h('div', { class: 'panel-head insp-head' },
    h('h2', { class: 'panel-title' }, copy('inspector')),
    h('span', { class: 'panel-count' }, `★ ${starred}장`));

  if (!r) {
    replace(el, tabs, h('div', { class: 'insp-body' }, head,
      h('div', { class: 'insp-preview', 'aria-hidden': 'true' }),
      h('p', { class: 'insp-note' }, '결과 카드를 누르면 여기에 크게 보이고 정보가 나옵니다.')));
    return;
  }

  const done = r.status === 'done';
  const preview = h('div', { class: 'insp-preview' },
    done ? h('img', { src: ctx.urlFor(r), alt: `${r.modelLabel} 결과 미리보기` }) : r.status === 'failed' ? h('span', { class: 'insp-error', role: 'alert' }, r.error) : h('span', { class: 'muted' }, '생성이 끝나면 여기에 보입니다.'));

  const cost = r.engine === 'cloudflare' ? `무료 · 약 ${r.neuronsPerImage || 0}뉴런(추정)`
    : isFreeEngine(r.engine) ? '무료' : r.costUsd == null ? '–' : `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? ' (추정)' : ''}`;
  // 엔진이 지원하지 않는 비율은 가까운 비율로 만듭니다. 자르기는 후처리(M4)에서 합니다.
  const aspectNote = done && r.sentAspect && r.sentAspect !== r.aspect ? ` → ${r.sentAspect}로 생성` : '';
  const info = h('dl', { class: 'insp-info' },
    r.name ? [h('dt', null, '이름'), h('dd', null, r.name)] : null,
    h('dt', null, '엔진'), h('dd', null, `${r.provider} · ${r.modelLabel}`),
    r.jobLabel ? [h('dt', null, '작업'), h('dd', null, r.jobLabel)] : null,
    h('dt', null, '모델 ID'), h('dd', null, r.model),
    h('dt', null, '크기'), h('dd', { class: 'num' }, done ? `${r.width} × ${r.height}` : '–', ` · 요청 비율 ${r.aspect}${aspectNote}`),
    h('dt', null, '시간'), h('dd', { class: 'num' }, r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}초` : '–'),
    h('dt', null, '비용'), h('dd', { class: 'num' }, cost));

  const body = h('div', { class: 'insp-body' },
    head, preview, info,
    h('div', { class: 'insp-divider' }),
    h('div', { class: 'field' }, '최종 프롬프트', h('div', { class: 'insp-prompt' }, r.finalPrompt)),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.copyPrompt(r.id) }, icon('copy', 14), '프롬프트 복사'),
      done ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.zoom(r.id) }, icon('zoom', 14), '확대') : null),
    h('p', { class: 'insp-note' }, '배경 제거, 크기·형식 바꾸기, 파비콘 세트, 프로젝트 폴더 저장은 다음 단계(M4)에서 이곳에 추가됩니다.'));

  const foot = h('div', { class: 'insp-foot' },
    h('button', { type: 'button', class: 'btn', disabled: r.status === 'running' || r.status === 'queued', onclick: () => actions.regenerate(r.id) }, '다시 생성'),
    h('button', { type: 'button', class: 'btn', disabled: r.status === 'running' || r.status === 'queued', onclick: (e) => otherMenu(e.currentTarget, r, ctx) }, '다른 엔진으로'),
    h('button', { type: 'button', class: 'btn btn-final wide', disabled: !done, onclick: () => actions.download(r.id) }, icon('download', 16), '원본 내려받기'));

  replace(el, tabs, body, foot);
}

let menu = null;
function otherMenu(btn, r, ctx) {
  if (!menu) { menu = h('div', { class: 'menu', popover: 'auto' }); document.body.append(menu); }
  const opts = ctx.engineOptions().filter((o) => !o.disabled && !(o.engine === r.engine && o.model === r.model));
  replace(menu,
    h('div', { class: 'menu-title' }, '같은 프롬프트로 다른 엔진에서 만들기'),
    opts.length ? opts.map((o) => h('button', {
      type: 'button', class: 'menu-item', onclick: () => { menu.hidePopover(); ctx.actions.regenerateWith(r.id, o.key); },
    }, o.label, h('span', { class: `badge ${o.free ? 'badge-free' : 'badge-paid'}` }, o.free ? '무료' : `$${fmtUsd(o.unitCostUsd)}`)))
      : h('div', { class: 'menu-title' }, '고를 수 있는 다른 엔진이 없습니다. 설정에서 모델을 켜 주세요.'));
  menu.showPopover();
  const rect = btn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, rect.top - menu.offsetHeight - 6)}px`;
  menu.querySelector('.menu-item')?.focus();
}
