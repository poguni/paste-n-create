// 결과 툴바와 결과 격자 (DESIGN.md 6.4, 6.5). 키보드: 화살표 이동, S ★, Enter 확대, Delete 삭제

import { h, icon, replace, keepFocus } from '../dom.js';
import { copy } from '../theme.js';
import { fmtUsd } from '../cost.js';

const secs = (ms) => `${(ms / 1000).toFixed(1)}초`;

export function mountResults({ toolbarEl, gridEl }, ctx) {
  const { state, actions } = ctx;
  const grid = h('div', { class: 'grid', role: 'list', 'aria-label': '생성 결과' });
  const empty = h('div', { class: 'empty' });
  const cards = new Map(); // id -> { el, v, theme }
  let focusId = null;

  // 다른 엔진으로 메뉴
  const menu = h('div', { class: 'menu', popover: 'auto' });
  document.body.append(menu);
  function openEngineMenu(btn, id) {
    const r = ctx.getResult(id);
    const opts = ctx.engineOptions().filter((o) => !o.disabled && !(o.engine === r.engine && o.model === r.model));
    replace(menu,
      h('div', { class: 'menu-title' }, '같은 프롬프트로 다른 엔진에서 만들기'),
      opts.length ? opts.map((o) => h('button', {
        type: 'button', class: 'menu-item',
        onclick: () => { menu.hidePopover(); actions.regenerateWith(id, o.key); },
      }, o.label, h('span', { class: `badge ${o.free ? 'badge-free' : 'badge-paid'}` }, o.free ? '무료' : `$${fmtUsd(o.unitCostUsd)}`)))
        : h('div', { class: 'menu-title' }, '고를 수 있는 다른 엔진이 없습니다. 설정에서 모델을 켜 주세요.'));
    menu.showPopover();
    const rect = btn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 8)}px`;
    menu.querySelector('.menu-item')?.focus();
  }

  function visible() {
    let list = state.results;
    if (state.starredOnly) list = list.filter((r) => r.starred);
    if (state.groupBy === 'engine') {
      const order = [];
      for (const r of list) { const k = `${r.engine}:${r.model}`; if (!order.includes(k)) order.push(k); }
      list = [...list].sort((a, b) => order.indexOf(`${a.engine}:${a.model}`) - order.indexOf(`${b.engine}:${b.model}`));
    } else {
      const order = [];
      for (const r of list) if (!order.includes(r.finalPrompt)) order.push(r.finalPrompt);
      list = [...list].sort((a, b) => order.indexOf(a.finalPrompt) - order.indexOf(b.finalPrompt));
    }
    return list;
  }

  function costText(r) {
    if (r.engine === 'openrouter-free') return '무료';
    if (r.status !== 'done') return '유료';
    return `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? '(추정)' : ''}`;
  }

  function stateText(r) {
    const base = r.status === 'running' ? copy('running') : copy('queued');
    return r.status === 'running' ? `${base} · ${secs(Date.now() - r.startedAt)}` : base;
  }

  function cardEl(r) {
    const isCur = r.id === state.currentId;
    const metaParts = [costText(r)];
    if (r.status === 'done') metaParts.push(secs(r.durationMs));
    const actBtn = (name, label, fn) => h('button', { type: 'button', class: 'act-btn', 'data-fk': name, 'aria-label': label, title: label, onclick: (e) => { e.stopPropagation(); fn(e); } }, icon(name, 16));

    let body;
    if (r.status === 'done') {
      body = h('img', { class: 'card-img', src: ctx.urlFor(r), alt: `${r.modelLabel} 결과: ${r.prompt}`, loading: 'lazy', decoding: 'async', draggable: 'false' });
    } else if (r.status === 'failed') {
      body = h('div', { class: 'card-state' },
        h('span', { class: 'fail-icon' }, icon('warn', 22)),
        h('span', { class: 'fail-msg', title: r.error }, r.error),
        h('span', { class: 'fail-actions' },
          h('button', { type: 'button', class: 'btn', 'data-fk': 'retry', onclick: (e) => { e.stopPropagation(); actions.retry(r.id); } }, '다시 시도'),
          h('button', { type: 'button', class: 'btn', 'data-fk': 'other', onclick: (e) => { e.stopPropagation(); openEngineMenu(e.currentTarget, r.id); } }, '다른 엔진으로')));
    } else {
      body = h('div', { class: 'card-state' },
        h('span', { class: 'load-ring', 'aria-hidden': 'true' }),
        h('span', { class: 'load-dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
        h('span', { class: 'state-text', dataset: { running: r.status === 'running' ? '1' : '' } }, stateText(r)),
        h('span', { class: 'load-bar', 'aria-hidden': 'true' }, h('span')),
        r.retryNote ? h('span', { class: 'state-retry' }, r.retryNote) : null);
    }

    const actions1 = r.status === 'done'
      ? [actBtn('zoom', '확대', () => actions.zoom(r.id)), actBtn('refresh', '다시 생성', () => actions.regenerate(r.id)), actBtn('download', '다운로드', () => actions.download(r.id)), actBtn('trash', '삭제', () => actions.remove(r.id))]
      : r.status === 'failed'
        ? [actBtn('trash', '삭제', () => actions.remove(r.id))]
        : [actBtn('close', '취소', () => actions.cancel(r.id))];

    const el = h('figure', {
      class: 'card', role: 'listitem', tabindex: (focusId || state.currentId) === r.id ? '0' : '-1',
      dataset: { id: r.id, status: r.status },
      'data-starred': r.starred, 'data-current': isCur,
      'aria-current': isCur ? 'true' : false,
      'aria-label': `${r.modelLabel}, ${r.status === 'done' ? '완료' : r.status === 'failed' ? '실패' : r.status === 'running' ? '생성 중' : '대기'}, ${costText(r)}${r.starred ? ', ★ 선택됨' : ''}`,
      onclick: () => actions.select(r.id),
      ondblclick: () => actions.zoom(r.id),
      onfocus: () => { focusId = r.id; },
    },
    h('div', { class: 'card-media' },
      body,
      h('span', { class: 'card-badge', 'data-free': r.engine === 'openrouter-free' }, r.engine === 'openrouter-free' ? '무료' : '유료'),
      h('div', { class: 'card-actions' }, actions1)),
    h('figcaption', { class: 'card-cap' },
      h('span', { class: 'cap-label' }, r.modelLabel),
      h('span', { class: 'cap-meta' }, metaParts.join(' · ')),
      h('span', { class: 'cap-provider' }, r.provider),
      h('span', { class: 'cap-cost' }, r.status === 'done' ? costText(r) : '–'),
      h('span', { class: 'cap-model' }, r.modelLabel),
      h('span', { class: 'cap-time' }, r.status === 'done' ? secs(r.durationMs) : '–'),
      h('button', {
        type: 'button', class: 'star-btn', 'data-fk': 'star', 'aria-pressed': String(Boolean(r.starred)), 'aria-label': r.starred ? '★ 선택 해제' : '★ 선택',
        onclick: (e) => { e.stopPropagation(); actions.toggleStar(r.id); },
      }, '★')));
    return el;
  }

  function update() {
    const list = visible();
    grid.dataset.bg = state.gridBg;
    if (!list.length) {
      replace(empty, state.results.length
        ? [h('b', null, '★ 표시한 결과가 없습니다.'), '카드의 ★을 누르거나 S 키로 고를 수 있습니다.']
        : [h('b', null, '아직 결과가 없습니다.'), '위에서 프롬프트를 쓰고 엔진을 고른 뒤 [생성하기]를 누르세요. Ctrl+Enter로도 시작합니다.']);
      replace(gridEl, empty);
      cards.clear();
      return;
    }
    if (empty.isConnected || !grid.isConnected) replace(gridEl, grid);
    const theme = document.documentElement.dataset.theme;
    const active = document.activeElement;
    const activeId = active?.closest?.('.card')?.dataset.id;
    const seen = new Set();
    const els = list.map((r) => {
      seen.add(r.id);
      const c = cards.get(r.id);
      const key = `${r.v}|${r.id === state.currentId}|${theme}|${(focusId || state.currentId) === r.id}`;
      if (c && c.key === key) return c.el;
      const el = cardEl(r);
      cards.set(r.id, { el, key });
      return el;
    });
    for (const id of [...cards.keys()]) if (!seen.has(id)) cards.delete(id);
    const same = els.length === grid.children.length && els.every((x, i) => grid.children[i] === x);
    if (!same) grid.replaceChildren(...els);
    if (!els.some((x) => x.tabIndex === 0)) els[0].tabIndex = 0;
    if (activeId && active && document.activeElement !== active) {
      // 같은 카드(새로 그려졌으면 새 요소)나 카드 안의 같은 버튼으로 초점을 돌려놓습니다.
      const card = cards.get(activeId)?.el;
      const target = active.isConnected ? active : active.classList.contains('card') ? card : (active.dataset.fk && card?.querySelector(`[data-fk="${CSS.escape(active.dataset.fk)}"]`)) || card;
      target?.focus({ preventScroll: true });
    }
  }

  // 키보드 조작
  grid.addEventListener('keydown', (e) => {
    const card = e.target.closest('.card');
    if (!card || e.target !== card) return;
    const items = [...grid.children];
    const i = items.indexOf(card);
    const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const id = card.dataset.id;
    let j = -1;
    if (e.key === 'ArrowRight') j = i + 1;
    else if (e.key === 'ArrowLeft') j = i - 1;
    else if (e.key === 'ArrowDown') j = i + cols;
    else if (e.key === 'ArrowUp') j = i - cols;
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); actions.toggleStar(id); return; }
    else if (e.key === 'Enter') { e.preventDefault(); actions.select(id); actions.zoom(id); return; }
    else if (e.key === ' ') { e.preventDefault(); actions.select(id); return; }
    else if (e.key === 'Delete') {
      e.preventDefault();
      const next = items[i + 1] || items[i - 1];
      focusId = next?.dataset.id || null;
      actions.remove(id);
      // 마지막 카드였으면 프롬프트 입력칸으로 초점을 옮깁니다.
      (cards.get(focusId)?.el || document.getElementById('prompt-input'))?.focus();
      return;
    }
    else return;
    e.preventDefault();
    const target = items[Math.max(0, Math.min(items.length - 1, j))];
    if (target && target !== card) {
      card.tabIndex = -1;
      target.tabIndex = 0;
      focusId = target.dataset.id;
      target.focus();
      actions.select(focusId);
    }
  });

  // 생성 중 카드의 걸린 시간만 갱신
  setInterval(() => {
    for (const el of grid.querySelectorAll('.state-text[data-running="1"]')) {
      const r = ctx.getResult(el.closest('.card')?.dataset.id);
      if (r?.status === 'running') el.textContent = stateText(r);
    }
  }, 200);

  function toolbar() {
    const rs = state.results;
    const done = rs.filter((r) => r.status === 'done').length;
    const running = rs.filter((r) => r.status === 'running').length;
    const queued = rs.filter((r) => r.status === 'queued').length;
    const failed = rs.filter((r) => r.status === 'failed').length;
    const starred = rs.filter((r) => r.starred).length;
    const status = [`완료 ${done}`, running && `생성 중 ${running}`, queued && `대기 ${queued}`, failed && `실패 ${failed}`].filter(Boolean).join(' · ');
    const bgBtn = (bg, label) => h('button', { type: 'button', class: 'bg-btn', dataset: { bg }, 'aria-label': label, title: label, 'aria-pressed': String(state.gridBg === bg), onclick: () => actions.setGridBg(bg) });
    keepFocus(toolbarEl, () => replace(toolbarEl,
      h('h2', { class: 'toolbar-title' }, copy('results', rs.length)),
      h('span', { class: 'toolbar-status num' }, rs.length ? status : ''),
      h('div', { class: 'toolbar-right' },
        h('div', { class: 'seg', role: 'group', 'aria-label': '보기 방식' },
          h('button', { type: 'button', 'aria-pressed': String(state.groupBy === 'engine'), onclick: () => actions.setGroupBy('engine') }, '엔진별'),
          h('button', { type: 'button', 'aria-pressed': String(state.groupBy === 'prompt'), onclick: () => actions.setGroupBy('prompt') }, '프롬프트별')),
        h('div', { class: 'bg-switch', role: 'group', 'aria-label': '배경 색' }, bgBtn('checker', '체커보드 배경'), bgBtn('white', '흰 배경'), bgBtn('black', '검은 배경')),
        h('button', { type: 'button', class: 'btn btn-sm star-filter', 'aria-pressed': String(state.starredOnly), onclick: () => actions.toggleStarredOnly() }, `★만 보기${starred ? ` ${starred}` : ''}`),
        starred >= 2 ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.compareStarred() }, '★ 나란히 보기') : null,
        rs.length ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.clearSession() }, '세션 비우기') : null)));
  }

  function render() {
    cards.clear();
    toolbar();
    update();
  }

  return { render, update, toolbar };
}
