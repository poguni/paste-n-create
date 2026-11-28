// 왼쪽 프리셋 목록 (DESIGN.md 6.2)

import { h, icon, replace } from '../dom.js';
import { copy } from '../theme.js';
import { REMOVE_BG_LABEL } from '../presets.js';

let searchInput = null;

export function renderPresets(el, ctx) {
  const { state, actions } = ctx;
  const q = state.presetQuery.trim().toLowerCase();
  const list = state.presets.filter((p) => !q || p.name.toLowerCase().includes(q) || p.summary.toLowerCase().includes(q));

  // 검색칸은 입력 중 초점을 잃지 않도록 한 번만 만듭니다.
  if (!searchInput) {
    searchInput = h('input', {
      type: 'search', placeholder: '프리셋 검색', 'aria-label': '프리셋 검색',
      oninput: (e) => actions.setPresetQuery(e.target.value),
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && (state.view === 'work' || state.view === 'batch') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) {
        e.preventDefault();
        searchInput.focus();
      }
    });
  }

  const listEl = h('div', { class: 'preset-list', role: 'list' },
    list.length ? list.map((p) => h('button', {
      type: 'button', class: 'preset', role: 'listitem',
      'aria-pressed': String(p.id === state.presetId),
      style: `--sw-a:${p.swatch[0]};--sw-b:${p.swatch[1]}`,
      title: p.summary,
      onclick: () => actions.selectPreset(p.id),
    },
    h('span', { class: 'preset-swatch', 'aria-hidden': 'true' }),
    h('span', { class: 'preset-text' },
      h('span', { class: 'preset-name' }, p.name),
      h('span', { class: 'preset-meta' }, [p.aspect, REMOVE_BG_LABEL[p.removeBg]].filter(Boolean).join(' · '))),
    h('span', { class: 'preset-ratio' }, p.aspect)))
      : h('div', { class: 'preset-empty' }, '맞는 프리셋이 없습니다.'));

  replace(el,
    h('div', { class: 'presets-top' },
      h('div', { class: 'panel-head' },
        h('h2', { class: 'panel-title' }, copy('presetsTitle')),
        h('span', { class: 'panel-count' }, `${state.presets.length}개`)),
      h('label', { class: 'search' }, icon('search', 16), searchInput, h('span', { class: 'search-kbd', 'aria-hidden': 'true' }, '/'))),
    listEl,
    h('div', { class: 'presets-foot' },
      h('button', { type: 'button', class: 'btn btn-sm presets-add', onclick: () => actions.editPreset() }, icon('plus', 14), '새 프리셋'),
      h('button', { type: 'button', class: 'link-btn', onclick: () => actions.editPreset(state.presetId) }, '고른 프리셋 편집')));
}
