// 프롬프트 패널 (DESIGN.md 6.3): 입력 방식 탭 → 프리셋 요약 → 최종 프롬프트 → 입력칸 → 엔진 칩 → 비율 → 예상 비용 → 생성

import { h, replace, keepFocus } from '../dom.js';
import { ASPECTS } from '../settings.js';
import { fmtUsd } from '../cost.js';

export function mountPrompt(el, ctx) {
  const { state, actions } = ctx;

  // 입력 중 초점을 지키기 위해 고정 요소는 한 번만 만듭니다.
  const summaryEl = h('span', { class: 'preset-summary' });
  const finalToggle = h('button', { type: 'button', class: 'link-btn final-toggle', 'aria-expanded': 'false', 'aria-controls': 'final-box', onclick: () => actions.toggleFinal() }, '최종 프롬프트 보기');
  const input = h('textarea', {
    class: 'prompt-input', rows: '2', id: 'prompt-input',
    placeholder: '무엇을 그릴까요? 예: 웃는 물방울 캐릭터, 파란색 계열, 둥근 형태',
    oninput: (e) => actions.setPrompt(e.target.value),
  });
  const finalText = h('textarea', { 'aria-label': '최종 프롬프트(직접 고칠 수 있음)', oninput: (e) => actions.setFinalOverride(e.target.value) });
  const finalNote = h('span');
  const finalReset = h('button', { type: 'button', class: 'link-btn', onclick: () => actions.resetFinal() }, '프리셋대로 되돌리기');
  const finalBox = h('div', { class: 'final-box', id: 'final-box', hidden: true },
    h('div', { class: 'final-box-row' }, finalNote, finalReset), finalText);
  const engineRow = h('div', { class: 'engine-row' });
  const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': '입력 방식' },
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'true' }, '한 줄'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-disabled': 'true', title: '목록 입력은 다음 단계(M3)에서 제공합니다.' }, '목록'),
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', 'aria-disabled': 'true', title: 'CSV 입력은 다음 단계(M3)에서 제공합니다.' }, 'CSV'));

  // 장 수 팝오버(A·C 테마)
  const countMenu = h('div', { class: 'menu', popover: 'auto', id: 'count-menu' });
  document.body.append(countMenu);
  let countKey = null;

  function openCountMenu(btn, key) {
    countKey = key;
    const cur = state.counts[key] || 0;
    replace(countMenu,
      h('div', { class: 'menu-title' }, '장 수'),
      [0, 1, 2, 3, 4].map((n) => h('button', {
        type: 'button', class: 'menu-item', role: 'menuitemradio', 'aria-checked': String(n === cur),
        onclick: () => {
          countMenu.hidePopover();
          actions.setCount(countKey, n);
          (engineRow.querySelector(`[data-fk="${CSS.escape(`count:${countKey}`)}"]`) || engineRow.querySelector(`[data-fk="${CSS.escape(`main:${countKey}`)}"]`))?.focus();
        },
      }, n === 0 ? '사용 안 함' : `${n}장`)));
    countMenu.showPopover();
    const r = btn.getBoundingClientRect();
    countMenu.style.left = `${Math.min(r.left, innerWidth - countMenu.offsetWidth - 8)}px`;
    countMenu.style.top = `${r.bottom + 6}px`;
    countMenu.querySelector('[aria-checked="true"]')?.focus();
  }

  function chipTitle(o) {
    const cost = o.engine === 'cloudflare' ? ` · 장당 약 ${o.neuronsPerImage}뉴런`
      : o.free ? '' : ` · 장당 약 $${fmtUsd(o.unitCostUsd)}${o.costIsEstimate ? '(추정)' : ''}`;
    return `${o.provider} · ${o.model}${cost}${o.hint ? ` · ${o.hint}` : ''}`;
  }

  function chip(o) {
    const n = state.counts[o.key] || 0;
    const selected = n > 0 && !o.disabled;
    const badgeText = o.note || (o.free ? '무료' : '유료');
    return h('div', { class: 'chip', 'data-selected': selected, 'data-free': o.free, 'data-disabled': o.disabled },
      h('button', {
        type: 'button', class: 'chip-main', 'aria-pressed': String(selected), disabled: o.disabled, 'data-fk': `main:${o.key}`,
        title: o.disabled ? `${o.provider} ${o.label}: ${o.hint || badgeText}` : chipTitle(o),
        onclick: () => actions.toggleEngine(o.key),
      },
      h('span', { class: 'chip-dot', 'aria-hidden': 'true' }),
      h('span', null, o.label),
      h('span', { class: `badge ${o.free ? 'badge-free' : 'badge-paid'}` }, badgeText)),
      h('button', {
        type: 'button', class: 'chip-count', disabled: o.disabled, 'aria-haspopup': 'true', 'data-fk': `count:${o.key}`,
        'aria-label': `${o.label} 장 수 (지금 ${n}장)`, onclick: (e) => openCountMenu(e.currentTarget, o.key),
      }, o.disabled ? '' : `×${n}`),
      h('span', { class: 'chip-stepper' },
        h('button', { type: 'button', class: 'stepper-btn', 'data-fk': `dec:${o.key}`, 'aria-label': `${o.label} 장 수 줄이기`, disabled: o.disabled || n <= 0, onclick: () => actions.setCount(o.key, n - 1) }, '−'),
        h('span', { class: 'stepper-val', 'aria-live': 'polite' }, String(o.disabled ? 0 : n)),
        h('button', { type: 'button', class: 'stepper-btn', 'data-fk': `inc:${o.key}`, 'aria-label': `${o.label} 장 수 늘리기`, disabled: o.disabled || n >= 4, onclick: () => actions.setCount(o.key, n + 1) }, '+')));
  }

  const genReason = h('div', { class: 'gen-reason', role: 'alert', hidden: true });
  const genBtn = h('button', { type: 'button', class: 'btn btn-primary gen-btn', onclick: () => actions.generate() });
  const estimateEl = h('span', { class: 'estimate', 'aria-live': 'polite' });

  function syncGenerate() {
    const chk = ctx.generateCheck();
    const n = chk.estimate.images;
    replace(genBtn, `생성하기 · ${n}장`, h('span', { class: 'gen-kbd' }, ' · Ctrl+Enter'));
    genBtn.disabled = !chk.ok;
    genReason.hidden = chk.ok || !chk.reason;
    genReason.textContent = chk.reason || '';
    const parts = [h('span', null, '예상 ', h('b', null, `$${fmtUsd(chk.estimate.usd)}`), chk.estimate.hasEstimate ? ' (추정 포함)' : '')];
    if (chk.estimate.orFree) parts.push(h('br'), `무료 ${chk.estimate.orFree}회 사용`);
    if (chk.estimate.cfNeurons) parts.push(h('br'), `Cloudflare 약 ${chk.estimate.cfNeurons.toLocaleString('en-US')}뉴런`);
    replace(estimateEl, parts);
  }

  function syncFinal() {
    const p = ctx.preset();
    replace(summaryEl, '프리셋 ', h('b', null, p.name), ` · ${state.aspect} · ${p.summary}`);
    finalToggle.textContent = state.showFinal ? '최종 프롬프트 닫기' : '최종 프롬프트 보기';
    finalToggle.setAttribute('aria-expanded', String(state.showFinal));
    finalBox.hidden = !state.showFinal;
    if (document.activeElement !== finalText) finalText.value = ctx.finalPrompt();
    finalNote.textContent = state.finalOverride !== null ? '직접 고친 문장으로 보냅니다.' : '프리셋 템플릿과 입력을 합친 실제 전송 문장입니다. 직접 고칠 수 있습니다.';
    finalReset.hidden = state.finalOverride === null;
  }

  function sync() {
    const opts = ctx.engineOptions();
    const aspectBtns = h('div', { class: 'aspects', role: 'group', 'aria-label': '비율' },
      ASPECTS.map((a) => h('button', { type: 'button', class: 'aspect-btn', 'data-fk': `aspect:${a}`, 'aria-pressed': String(a === state.aspect), onclick: () => actions.setAspect(a) }, a)));
    const aspectSelect = h('label', { class: 'aspect-field' }, '비율',
      h('select', { class: 'select', 'data-fk': 'aspect-select', onchange: (e) => actions.setAspect(e.target.value) },
        ASPECTS.map((a) => h('option', { value: a, selected: a === state.aspect }, a))));
    keepFocus(engineRow, () => replace(engineRow,
      opts.map(chip),
      h('span', { class: 'vdiv', 'aria-hidden': 'true' }),
      aspectBtns, aspectSelect,
      h('div', { class: 'gen-area' }, estimateEl, h('div', { class: 'gen-wrap' }, genReason, genBtn))));
    syncFinal();
    syncGenerate();
  }

  function render() {
    if (input.value !== state.prompt) input.value = state.prompt;
    replace(el,
      h('div', { class: 'prompt-top' }, tabs, summaryEl, finalToggle),
      h('label', { class: 'prompt-body' }, h('span', { class: 'sr-only' }, '프롬프트'), input),
      finalBox,
      engineRow);
    sync();
  }

  return { render, sync, syncGenerate, syncFinal };
}
