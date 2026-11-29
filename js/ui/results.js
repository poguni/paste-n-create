// 결과 툴바와 비교 격자 (PRD F3, DESIGN.md 6.4, 6.5). 키보드: 화살표 이동, S ★, Enter 확대, Delete 삭제, B 배경 제거, D 내려받기
// 엔진별: 열 = 엔진·모델, 행 = 같은 엔진의 여러 장 / 프롬프트별: 행 묶음 = 프롬프트, 열 = 엔진. 엔진이 하나면 흐르는 격자.

import { h, icon, replace, keepFocus } from '../dom.js';
import { copy } from '../theme.js';
import { fmtUsd, isFreeEngine } from '../cost.js';

const secs = (ms) => `${(ms / 1000).toFixed(1)}초`;
const colKey = (r) => `${r.engine}:${r.model}`;
const SIZES = [['s', '작', '작게'], ['m', '중', '중간'], ['l', '대', '크게']];

export function mountResults({ toolbarEl, gridEl }, ctx) {
  const { state, actions } = ctx;
  const grid = h('div', { class: 'grid', role: 'list', 'aria-label': '생성 결과' });
  const empty = h('div', { class: 'empty' });
  const cards = new Map(); // id -> { el, key }
  const extras = new Map(); // 열 제목·프롬프트 묶음 제목: 내용 문자열 -> el
  let focusId = null;

  // Flow 대기 카드의 [파일 고르기]
  let pickTarget = null;
  const fileInput = h('input', {
    type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true, hidden: true,
    onchange: (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (files.length) actions.importFiles(files, { targetId: pickTarget, source: 'file' });
    },
  });
  document.body.append(fileInput);

  // 다른 엔진으로 메뉴
  const menu = h('div', { class: 'menu', popover: 'auto' });
  document.body.append(menu);
  /** ids: 다시 만들 결과들(한 장이면 그 엔진은 목록에서 뺍니다) */
  function openEngineMenu(btn, ids) {
    const one = ids.length === 1 ? ctx.getResult(ids[0]) : null;
    const opts = ctx.engineOptions().filter((o) => !o.disabled && !(one && o.engine === one.engine && o.model === one.model));
    replace(menu,
      h('div', { class: 'menu-title' }, one ? '같은 프롬프트로 다른 엔진에서 만들기' : `★ ${ids.length}장을 같은 프롬프트로 다시 만들기`),
      opts.length ? opts.map((o) => h('button', {
        type: 'button', class: 'menu-item', title: o.hint || '',
        onclick: () => { menu.hidePopover(); actions.regenerateMany(ids, o.key); },
      }, o.label, h('span', { class: `badge ${o.free ? 'badge-free' : 'badge-paid'}` }, o.free ? '무료' : `$${fmtUsd(o.unitCostUsd * ids.length)}`)))
        : h('div', { class: 'menu-title' }, '고를 수 있는 다른 엔진이 없습니다. 설정에서 모델을 켜 주세요.'));
    menu.showPopover();
    const rect = btn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 8)}px`;
    menu.querySelector('.menu-item')?.focus();
  }

  /** 열(엔진·모델) 순서: 엔진 칩 순서, 목록에 없는 모델은 뒤에 */
  function columnsOf(list) {
    const order = ctx.engineOptions().map((o) => o.key);
    const keys = [];
    for (const r of list) { const k = colKey(r); if (!keys.includes(k)) keys.push(k); }
    const rank = (k) => { const i = order.indexOf(k); return i < 0 ? order.length + keys.indexOf(k) : i; };
    return keys.sort((a, b) => rank(a) - rank(b));
  }

  function filtered() {
    let list = state.results;
    if (state.starredOnly) list = list.filter((r) => r.starred);
    if (state.engineFilter) list = list.filter((r) => colKey(r) === state.engineFilter);
    return list;
  }

  /** 격자 배치. 돌려주는 items는 화면(DOM) 순서이며 행 우선입니다. col·row가 없으면 자동 배치. */
  function layout(list) {
    const cols = columnsOf(list);
    const matrix = cols.length > 1;
    const items = [];
    const perCol = (rs) => cols.map((k) => rs.filter((r) => colKey(r) === k));
    const pushRows = (per, row0) => {
      const height = Math.max(1, ...per.map((a) => a.length));
      for (let ri = 0; ri < height; ri++) per.forEach((a, ci) => { if (a[ri]) items.push({ type: 'card', r: a[ri], col: ci + 1, row: row0 + ri }); });
      return height;
    };
    if (matrix) perCol(list).forEach((rs, ci) => items.push({ type: 'head', key: cols[ci], rs, col: ci + 1, row: 1 }));
    if (state.groupBy === 'engine') {
      if (!matrix) for (const r of list) items.push({ type: 'card', r });
      else pushRows(perCol(list), 2);
      return { matrix, cols, items };
    }
    const byPrompt = new Map();
    for (const r of list) {
      if (!byPrompt.has(r.finalPrompt)) byPrompt.set(r.finalPrompt, { prompt: r.finalPrompt, rs: [] });
      byPrompt.get(r.finalPrompt).rs.push(r);
    }
    const groups = [...byPrompt.values()];
    // 엔진이 하나이고 프롬프트마다 1장이면 묶음 제목 없이 이어서 보여 줍니다(일괄 초안 80장 등).
    const labels = matrix || groups.some((g) => g.rs.length > 1);
    let row = 2;
    for (const g of groups) {
      if (labels) items.push({ type: 'group', g, row: matrix ? row : 0 });
      if (!matrix) { for (const r of g.rs) items.push({ type: 'card', r }); continue; }
      row += 1 + pushRows(perCol(g.rs), row + 1);
    }
    return { matrix, cols, items };
  }

  function headEl(key, rs) {
    const r = rs[0];
    const free = isFreeEngine(r.engine);
    const done = rs.filter((x) => x.status === 'done');
    const usd = done.reduce((n, x) => n + (Number(x.costUsd) || 0), 0);
    const neurons = r.engine === 'cloudflare' ? done.reduce((n, x) => n + (Number(x.neuronsPerImage) || 0), 0) : 0;
    const sum = `${rs.length}장${free ? (neurons ? ` · 약 ${neurons}뉴런` : '') : ` · $${fmtUsd(usd)}`}`;
    const id = `head|${key}|${r.provider}|${r.modelLabel}|${sum}`;
    if (!extras.has(id)) {
      extras.set(id, h('div', { class: 'col-head', 'aria-hidden': 'true', title: `${r.provider} · ${r.model}` },
        h('span', { class: 'col-head-name' }, r.modelLabel),
        h('span', { class: 'col-head-sub' },
          h('span', { class: `badge ${free ? 'badge-free' : 'badge-paid'}` }, free ? '무료' : '유료'),
          h('span', { class: 'col-head-provider' }, r.provider),
          h('span', { class: 'col-head-sum num' }, sum))));
    }
    return extras.get(id);
  }

  function groupEl(g) {
    const id = `group|${g.prompt}|${g.rs.length}`;
    if (!extras.has(id)) {
      extras.set(id, h('div', { class: 'prompt-group', 'aria-hidden': 'true', title: g.prompt },
        h('span', { class: 'prompt-group-label' }, '프롬프트'),
        h('span', { class: 'prompt-group-text' }, g.prompt || '(빈 프롬프트)'),
        h('span', { class: 'prompt-group-count num' }, `${g.rs.length}장`)));
    }
    return extras.get(id);
  }

  function costText(r) {
    if (r.engine === 'import') return '가져옴';
    if (isFreeEngine(r.engine)) return '무료';
    if (r.status !== 'done') return '유료';
    return `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? '(추정)' : ''}`;
  }

  function stateText(r) {
    const base = r.status === 'running' ? copy('running') : copy('queued');
    return r.status === 'running' ? `${base} · ${secs(Date.now() - r.startedAt)}` : base;
  }

  const statusText = (r) => ({ done: '완료', failed: '실패', running: '생성 중', waiting: 'Flow 결과 기다리는 중' })[r.status] || '대기';

  function cardEl(r) {
    const isCur = r.id === state.currentId;
    const metaParts = [costText(r)];
    if (r.status === 'done' && r.durationMs > 0) metaParts.push(secs(r.durationMs));
    const actBtn = (name, label, fn) => h('button', { type: 'button', class: 'act-btn', 'data-fk': name, 'aria-label': label, title: label, onclick: (e) => { e.stopPropagation(); fn(e); } }, icon(name, 16));

    let body;
    if (r.status === 'done') {
      body = h('img', { class: 'card-img', src: ctx.urlFor(r), alt: `${r.modelLabel} 결과: ${r.prompt}`, loading: 'lazy', decoding: 'async', draggable: 'false' });
    } else if (r.status === 'waiting') {
      // DESIGN 6.5 Flow 대기: 점선 테두리 안에 안내
      const folder = state.flowFolder;
      body = h('div', { class: 'card-state card-wait' },
        h('span', { class: 'wait-title' }, 'Flow 결과 기다리는 중'),
        h('span', { class: 'wait-help' }, state.flowWatching ? `"${folder?.name}" 폴더를 지켜보는 중 · 끌어다 놓거나 Ctrl+V` : '끌어다 놓거나 Ctrl+V'),
        h('span', { class: 'fail-actions' },
          h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'pick', onclick: (e) => { e.stopPropagation(); pickTarget = r.id; fileInput.click(); } }, '파일 고르기'),
          state.flowWatching ? null : h('button', {
            type: 'button', class: 'btn btn-sm', 'data-fk': 'watch',
            title: '다운로드 폴더 안의 하위 폴더(예: flow)를 연결하면 내려받는 즉시 이 카드를 채웁니다.',
            onclick: (e) => { e.stopPropagation(); if (folder) actions.resumeFlowWatch(); else actions.connectFlowFolder(); },
          }, folder ? '폴더 감시 다시 시작' : '폴더 연결')));
    } else if (r.status === 'failed') {
      body = h('div', { class: 'card-state' },
        h('span', { class: 'fail-icon' }, icon('warn', 22)),
        h('span', { class: 'fail-msg', title: r.error }, r.error),
        h('span', { class: 'fail-actions' },
          h('button', { type: 'button', class: 'btn', 'data-fk': 'retry', onclick: (e) => { e.stopPropagation(); actions.retry(r.id); } }, '다시 시도'),
          h('button', { type: 'button', class: 'btn', 'data-fk': 'other', onclick: (e) => { e.stopPropagation(); openEngineMenu(e.currentTarget, [r.id]); } }, '다른 엔진으로')));
    } else {
      body = h('div', { class: 'card-state' },
        h('span', { class: 'load-ring', 'aria-hidden': 'true' }),
        h('span', { class: 'load-dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
        h('span', { class: 'state-text', dataset: { running: r.status === 'running' ? '1' : '' } }, stateText(r)),
        h('span', { class: 'load-bar', 'aria-hidden': 'true' }, h('span')),
        r.retryNote ? h('span', { class: 'state-retry' }, r.retryNote) : null);
    }

    const actions1 = r.status === 'done'
      ? [actBtn('zoom', '확대', () => actions.zoom(r.id)), ctx.isOutside(r) ? null : actBtn('refresh', '다시 생성', () => actions.regenerate(r.id)), actBtn('download', '다운로드', () => actions.download(r.id)), actBtn('trash', '삭제', () => actions.remove(r.id))]
      : r.status === 'failed' || r.status === 'waiting'
        ? [actBtn('trash', '삭제', () => actions.remove(r.id))]
        : [actBtn('close', '취소', () => actions.cancel(r.id))];

    const el = h('figure', {
      class: 'card', role: 'listitem', tabindex: (focusId || state.currentId) === r.id ? '0' : '-1',
      dataset: { id: r.id, status: r.status },
      'data-starred': r.starred, 'data-current': isCur,
      'aria-current': isCur ? 'true' : false,
      'aria-label': `${r.name || r.modelLabel}, ${statusText(r)}, ${costText(r)}${r.starred ? ', ★ 선택됨' : ''}${state.refId === r.id ? ', 기준 이미지' : ''}`,
      onclick: () => actions.select(r.id),
      ondblclick: () => actions.zoom(r.id),
      onfocus: () => { focusId = r.id; },
      title: [r.name, r.prompt].filter(Boolean).join(' · ') || r.modelLabel,
    },
    h('div', { class: 'card-media' },
      body,
      h('span', { class: 'card-badge', 'data-free': isFreeEngine(r.engine) }, r.engine === 'import' ? '가져옴' : isFreeEngine(r.engine) ? '무료' : '유료'),
      state.refId === r.id ? h('span', { class: 'card-ref', title: '기준 이미지: 새로 만드는 이미지에 함께 보내 화풍을 맞춥니다.' }, '기준') : null,
      r.bgStatus ? h('span', { class: 'card-tag', 'data-busy': 'true' }, r.bgStatus === 'running' ? '배경 지우는 중' : '배경 제거 대기')
        : r.useBg && r.bgBlobKey ? h('span', { class: 'card-tag' }, '배경 제거') : null,
      h('div', { class: 'card-actions' }, actions1)),
    h('figcaption', { class: 'card-cap' },
      h('span', { class: 'cap-label' }, r.modelLabel),
      h('span', { class: 'cap-meta' }, metaParts.join(' · ')),
      h('span', { class: 'cap-provider' }, r.provider),
      h('span', { class: 'cap-cost' }, r.status === 'done' ? costText(r) : '–'),
      h('span', { class: 'cap-model' }, r.modelLabel),
      h('span', { class: 'cap-time' }, r.status === 'done' && r.durationMs > 0 ? secs(r.durationMs) : '–'),
      h('button', {
        type: 'button', class: 'star-btn', 'data-fk': 'star', 'aria-pressed': String(Boolean(r.starred)), 'aria-label': r.starred ? '★ 선택 해제' : '★ 선택',
        onclick: (e) => { e.stopPropagation(); actions.toggleStar(r.id); },
      }, '★')));
    return el;
  }

  function update() {
    // 고른 엔진의 결과가 모두 지워졌으면 필터를 풉니다.
    if (state.engineFilter && !state.results.some((r) => colKey(r) === state.engineFilter)) state.engineFilter = '';
    const list = filtered();
    grid.dataset.bg = state.gridBg;
    if (!list.length) {
      replace(empty, state.results.length
        ? [h('b', null, '★ 표시한 결과가 없습니다.'), '카드의 ★을 누르거나 S 키로 고를 수 있습니다.']
        : [h('b', null, '아직 결과가 없습니다.'), '위에서 프롬프트를 쓰고 엔진을 고른 뒤 [생성하기]를 누르세요. 여러 엔진을 고르면 나란히 비교합니다. Ctrl+Enter로도 시작합니다.',
          h('br'), '이미 있는 이미지는 여기로 끌어다 놓거나 Ctrl+V로 붙여 넣으면 가져옵니다.']);
      replace(gridEl, empty);
      cards.clear();
      return;
    }
    const lay = layout(list);
    grid.dataset.layout = lay.matrix ? 'matrix' : 'flow';
    grid.dataset.size = state.cardSize;
    grid.style.setProperty('--cols', String(lay.cols.length));
    if (empty.isConnected || !grid.isConnected) replace(gridEl, grid);
    const theme = document.documentElement.dataset.theme;
    const active = document.activeElement;
    const activeId = active?.closest?.('.card')?.dataset.id;
    const seen = new Set();
    const usedExtras = new Set();
    const cardEls = [];
    const els = lay.items.map((it) => {
      let el;
      if (it.type === 'card') {
        const r = it.r;
        seen.add(r.id);
        const c = cards.get(r.id);
        const key = `${r.v}|${r.id === state.currentId}|${theme}|${(focusId || state.currentId) === r.id}|${state.refId === r.id}|${r.status === 'waiting' ? `${state.flowWatching}${state.flowFolder?.name}` : ''}`;
        if (c && c.key === key) el = c.el;
        else { el = cardEl(r); cards.set(r.id, { el, key }); }
        cardEls.push(el);
      } else {
        el = it.type === 'head' ? headEl(it.key, it.rs) : groupEl(it.g);
        usedExtras.add(el);
      }
      el.style.gridColumn = it.type === 'group' ? '1 / -1' : it.col ? String(it.col) : '';
      el.style.gridRow = it.row ? String(it.row) : '';
      return el;
    });
    for (const id of [...cards.keys()]) if (!seen.has(id)) cards.delete(id);
    for (const [k, el] of [...extras]) if (!usedExtras.has(el)) extras.delete(k);
    const same = els.length === grid.children.length && els.every((x, i) => grid.children[i] === x);
    if (!same) grid.replaceChildren(...els);
    if (!cardEls.some((x) => x.tabIndex === 0)) cardEls[0].tabIndex = 0;
    if (activeId && active && document.activeElement !== active) {
      // 같은 카드(새로 그려졌으면 새 요소)나 카드 안의 같은 버튼으로 초점을 돌려놓습니다.
      const card = cards.get(activeId)?.el;
      const target = active.isConnected ? active : active.classList.contains('card') ? card : (active.dataset.fk && card?.querySelector(`[data-fk="${CSS.escape(active.dataset.fk)}"]`)) || card;
      target?.focus({ preventScroll: true });
    }
  }

  /** 화면에서 바로 위·아래 줄에 있는 카드 중 가로 위치가 가장 가까운 것(배치 방식과 상관없이 동작) */
  function vertical(card, items, dir) {
    const r0 = card.getBoundingClientRect();
    const cx = r0.left + r0.width / 2;
    const cand = items.filter((x) => x !== card).map((x) => ({ x, r: x.getBoundingClientRect() }))
      .filter(({ r }) => (dir > 0 ? r.top >= r0.bottom - 1 : r.bottom <= r0.top + 1));
    if (!cand.length) return card;
    const edgeOf = (r) => (dir > 0 ? r.top : r.bottom);
    const edge = dir > 0 ? Math.min(...cand.map((c) => edgeOf(c.r))) : Math.max(...cand.map((c) => edgeOf(c.r)));
    const dist = (c) => Math.abs(c.r.left + c.r.width / 2 - cx);
    return cand.filter((c) => Math.abs(edgeOf(c.r) - edge) < 4).reduce((b, c) => (dist(c) < dist(b) ? c : b)).x;
  }

  // 키보드 조작
  grid.addEventListener('keydown', (e) => {
    const card = e.target.closest('.card');
    if (!card || e.target !== card) return;
    const items = [...grid.querySelectorAll(':scope > .card')];
    const i = items.indexOf(card);
    const id = card.dataset.id;
    let j = -1;
    if (e.key === 'ArrowRight') j = i + 1;
    else if (e.key === 'ArrowLeft') j = i - 1;
    else if (e.key === 'ArrowDown') j = items.indexOf(vertical(card, items, 1));
    else if (e.key === 'ArrowUp') j = items.indexOf(vertical(card, items, -1));
    else if (e.key === 's' || e.key === 'S') { e.preventDefault(); actions.toggleStar(id); return; }
    else if (e.key === 'Enter') { e.preventDefault(); actions.select(id); actions.zoom(id); return; }
    else if (e.key === ' ') { e.preventDefault(); actions.select(id); return; }
    else if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); actions.select(id); actions.removeBg([id]); return; }
    else if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); actions.download(id); return; }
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
    const waiting = rs.filter((r) => r.status === 'waiting').length;
    const status = [`완료 ${done}`, running && `생성 중 ${running}`, queued && `대기 ${queued}`, waiting && `Flow 대기 ${waiting}`, failed && `실패 ${failed}`].filter(Boolean).join(' · ');
    const bgBtn = (bg, label) => h('button', { type: 'button', class: 'bg-btn', dataset: { bg }, 'aria-label': label, title: label, 'aria-pressed': String(state.gridBg === bg), onclick: () => actions.setGridBg(bg) });
    const cols = columnsOf(rs);
    const colName = (k) => { const r = rs.find((x) => colKey(x) === k); return `${r.provider} · ${r.modelLabel}`; };
    const filter = cols.length > 1 || state.engineFilter
      ? h('select', { class: 'select select-sm', 'aria-label': '엔진 필터', 'data-fk': 'engine-filter', onchange: (e) => actions.setEngineFilter(e.target.value) },
        h('option', { value: '' }, `모든 엔진 (${cols.length})`),
        cols.map((k) => h('option', { value: k, selected: state.engineFilter === k }, colName(k))))
      : null;
    keepFocus(toolbarEl, () => replace(toolbarEl,
      h('h2', { class: 'toolbar-title' }, copy('results', rs.length)),
      h('span', { class: 'toolbar-status num' }, rs.length ? status : ''),
      h('div', { class: 'toolbar-right' },
        h('div', { class: 'seg', role: 'group', 'aria-label': '보기 방식' },
          h('button', { type: 'button', 'aria-pressed': String(state.groupBy === 'engine'), onclick: () => actions.setGroupBy('engine') }, '엔진별'),
          h('button', { type: 'button', 'aria-pressed': String(state.groupBy === 'prompt'), onclick: () => actions.setGroupBy('prompt') }, '프롬프트별')),
        filter,
        h('div', { class: 'seg seg-size', role: 'group', 'aria-label': '카드 크기' },
          SIZES.map(([v, t, label]) => h('button', { type: 'button', 'aria-pressed': String(state.cardSize === v), 'aria-label': `카드 ${label}`, title: `카드 ${label}`, onclick: () => actions.setCardSize(v) }, t))),
        h('div', { class: 'bg-switch', role: 'group', 'aria-label': '배경 색' }, bgBtn('checker', '체커보드 배경'), bgBtn('white', '흰 배경'), bgBtn('black', '검은 배경')),
        h('button', { type: 'button', class: 'btn btn-sm star-filter', 'aria-pressed': String(state.starredOnly), onclick: () => actions.toggleStarredOnly() }, `★만 보기${starred ? ` ${starred}` : ''}`),
        starred >= 2 ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.compareStarred() }, '★ 나란히 보기') : null,
        starred ? h('button', {
          type: 'button', class: 'btn btn-sm', 'aria-haspopup': 'true', title: '★ 표시한 결과를 같은 프롬프트·프리셋으로 다른 엔진에서 다시 만듭니다(초안 → 업그레이드).',
          onclick: (e) => openEngineMenu(e.currentTarget, rs.filter((r) => r.starred).map((r) => r.id)),
        }, '★ 다른 엔진으로') : null,
        rs.length ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.clearSession() }, '세션 비우기') : null)));
  }

  function render() {
    cards.clear();
    extras.clear();
    toolbar();
    update();
  }

  return { render, update, toolbar };
}
