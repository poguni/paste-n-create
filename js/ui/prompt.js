// 프롬프트 패널 (DESIGN.md 6.3): 입력 방식 탭 → 프리셋 요약 → 최종 프롬프트 → 입력칸 → 엔진 칩 → 비율 → 예상 비용 → 생성
// 일괄 생성 화면(DESIGN 6.7)에서는 같은 자리에 목록·CSV 입력과 대기열 표를 보여 줍니다.

import { h, icon, replace, keepFocus } from '../dom.js';
import { ASPECTS } from '../settings.js';
import { fmtUsd } from '../cost.js';
import { renderQueue } from './queue.js';

const LIST_EXAMPLE = '잠자리\n호랑나비 | 날개를 활짝 편 호랑나비\n장수풍뎅이';
const CSV_EXAMPLE = 'name,prompt,preset,engine,aspect,remove_bg\ndragonfly,푸른 잠자리,세밀화(도감),cloudflare,3:4,no\nbutterfly,날개를 편 호랑나비,,,,yes';

/** CSV 파일 읽기: UTF-8이 아니면(엑셀 기본 저장) EUC-KR로 다시 읽습니다. */
async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('euc-kr').decode(buf);
  }
}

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
  // 긴 프롬프트를 한 번에 비웁니다(최종 프롬프트를 직접 고친 내용도 함께 풀림).
  const clearBtn = h('button', {
    type: 'button', class: 'link-btn prompt-clear', title: '입력한 프롬프트를 모두 지웁니다.',
    onclick: () => { input.value = ''; actions.setPrompt(''); input.focus(); },
  }, '프롬프트 삭제');
  const finalText = h('textarea', { 'aria-label': '최종 프롬프트(직접 고칠 수 있음)', oninput: (e) => actions.setFinalOverride(e.target.value) });
  const finalNote = h('span');
  const finalReset = h('button', { type: 'button', class: 'link-btn', onclick: () => actions.resetFinal() }, '프리셋대로 되돌리기');
  const finalBox = h('div', { class: 'final-box', id: 'final-box', hidden: true },
    h('div', { class: 'final-box-row' }, finalNote, finalReset), finalText);
  const engineRow = h('div', { class: 'engine-row' });
  // 기준 이미지(PRD F12) 표시: 정했을 때만 보입니다.
  const refBox = h('span', { class: 'ref-chip', hidden: true });
  const flowBtn = h('button', {
    type: 'button', class: 'btn flow-btn',
    title: '최종 프롬프트를 복사하고 Google Flow를 새 탭에서 엽니다. 만든 이미지는 내려받아 끌어다 놓거나 Ctrl+V로 가져옵니다.',
    onclick: () => actions.sendToFlow(),
  }, 'Flow로 보내기');

  // 일괄 생성 입력(고정 요소: 입력 중 초점 유지)
  const listInput = h('textarea', {
    class: 'prompt-input batch-input', rows: '4', id: 'list-input', 'aria-label': '목록(줄마다 하나)',
    placeholder: `줄마다 하나씩 넣습니다. "이름 | 설명"으로 쓰면 이름은 파일 이름에 씁니다.\n예:\n${LIST_EXAMPLE}`,
    oninput: (e) => actions.setListText(e.target.value),
  });
  const csvInput = h('textarea', {
    class: 'prompt-input batch-input', rows: '4', id: 'csv-input', 'aria-label': 'CSV 내용', spellcheck: 'false',
    placeholder: `CSV를 붙여 넣거나 파일을 여세요. 첫 줄은 열 이름입니다(name, prompt 필수).\n${CSV_EXAMPLE}`,
    oninput: (e) => actions.setCsvText(e.target.value),
  });
  const fileInput = h('input', {
    type: 'file', accept: '.csv,.tsv,.txt,text/csv', hidden: true,
    onchange: async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      csvInput.value = await readTextFile(f);
      actions.setCsvText(csvInput.value);
    },
  });
  const csvTools = h('div', { class: 'batch-tools' },
    h('button', { type: 'button', class: 'btn btn-sm', onclick: () => fileInput.click() }, icon('upload', 14), 'CSV 파일 열기'),
    h('button', { type: 'button', class: 'link-btn', onclick: () => { csvInput.value = CSV_EXAMPLE; actions.setCsvText(csvInput.value); } }, '예시 넣기'),
    h('span', { class: 'batch-help' }, '열: name·prompt(필수), preset·engine·aspect·remove_bg(선택). preset에 "-"를 쓰면 템플릿 없이 그대로 보냅니다.'),
    fileInput);
  const batchInfo = h('div', { class: 'batch-info', 'aria-live': 'polite' });
  const queueBox = h('div', { class: 'queue-box' });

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

  function syncBatchInfo(chk) {
    if (state.view !== 'batch' || state.batchTab !== 'input') return;
    const n = chk.parsed.items.length;
    const msgs = [...chk.parsed.errors, ...chk.warnings];
    replace(batchInfo,
      h('div', { class: 'batch-count' }, n ? h('b', null, `항목 ${n}개`) : '항목 0개', n ? ` · 만들 장 수 ${chk.estimate.images}장` : ''),
      chk.capacity.map((c) => h('div', { class: 'batch-cap', 'data-ok': String(c.ok) }, c.ok ? '' : '⚠ ', c.text)),
      msgs.length ? h('ul', { class: 'batch-warn' }, msgs.slice(0, 3).map((m) => h('li', null, m)), msgs.length > 3 ? h('li', null, `외 ${msgs.length - 3}건`) : null) : null);
  }

  function syncGenerate() {
    const chk = ctx.generateCheck();
    const n = chk.estimate.images;
    const batch = state.view === 'batch';
    replace(genBtn, batch ? `시작 · ${n}장` : `생성하기 · ${n}장`, h('span', { class: 'gen-kbd' }, ' · Ctrl+Enter'));
    syncBatchInfo(chk);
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
    replace(summaryEl, '프리셋 ', h('b', null, p.name), ` · ${state.aspect}${p.summary ? ` · ${p.summary}` : ''} `,
      h('button', { type: 'button', class: 'link-btn preset-edit', 'aria-label': `프리셋 ${p.name} 편집`, onclick: () => actions.editPreset(p.id) }, '편집'));
    finalToggle.textContent = state.showFinal ? '최종 프롬프트 닫기' : '최종 프롬프트 보기';
    finalToggle.setAttribute('aria-expanded', String(state.showFinal));
    finalBox.hidden = !state.showFinal;
    if (document.activeElement !== finalText) finalText.value = ctx.finalPrompt();
    finalNote.textContent = state.finalOverride !== null ? '직접 고친 문장으로 보냅니다.' : '프리셋 템플릿과 입력을 합친 실제 전송 문장입니다. 직접 고칠 수 있습니다.';
    finalReset.hidden = state.finalOverride === null;
  }

  function syncRef() {
    const r = state.refId ? ctx.getResult(state.refId) : null;
    refBox.hidden = !r;
    if (!r) { refBox.replaceChildren(); return; }
    const ps = ctx.picks();
    const on = ps.filter((o) => ctx.refSupported(o)).map((o) => o.label);
    const off = ps.filter((o) => !ctx.refSupported(o)).map((o) => o.label);
    const text = !ps.length ? '참조 이미지를 받는 엔진에 함께 보냅니다'
      : on.length ? `함께 보냄: ${on.join(', ')}${off.length ? ` · 안 보냄: ${off.join(', ')}` : ''} · 입력 이미지 비용이 조금 더 들 수 있음(예상 비용에는 빠짐)`
        : '고른 엔진은 참조 이미지를 받지 않아 프리셋 문구만 씁니다';
    replace(refBox,
      h('img', { class: 'ref-thumb', src: ctx.urlFor(r), alt: '', draggable: 'false' }),
      h('span', { class: 'ref-text' }, h('b', null, '기준 이미지'), ` · ${text}`),
      h('button', { type: 'button', class: 'link-btn', 'data-fk': 'ref-clear', 'aria-label': '기준 이미지 해제', onclick: () => actions.setReference(null) }, '해제'));
  }

  function syncFlowBtn() {
    // 폴더 감시 중이면 초록 점으로 알립니다(시작·멈춤은 대기 카드와 설정 화면에서).
    replace(flowBtn, state.flowWatching ? h('span', { class: 'live-dot', 'aria-hidden': 'true' }) : null, 'Flow로 보내기');
    flowBtn.title = `최종 프롬프트를 복사하고 Google Flow를 새 탭에서 엽니다. ${state.flowWatching ? `"${state.flowFolder?.name}" 폴더를 지켜보는 중이라 내려받으면 바로 가져옵니다.` : '만든 이미지는 내려받아 끌어다 놓거나 Ctrl+V로 가져옵니다.'}`;
  }

  function sync() {
    if (state.view === 'batch' && state.batchTab === 'queue') return syncQueue();
    syncRef();
    syncFlowBtn();
    const opts = ctx.chipOptions();
    const aspectBtns = h('div', { class: 'aspects', role: 'group', 'aria-label': '비율' },
      ASPECTS.map((a) => h('button', { type: 'button', class: 'aspect-btn', 'data-fk': `aspect:${a}`, 'aria-pressed': String(a === state.aspect), onclick: () => actions.setAspect(a) }, a)));
    const aspectSelect = h('label', { class: 'aspect-field' }, '비율',
      h('select', { class: 'select', 'data-fk': 'aspect-select', onchange: (e) => actions.setAspect(e.target.value) },
        ASPECTS.map((a) => h('option', { value: a, selected: a === state.aspect }, a))));
    keepFocus(engineRow, () => replace(engineRow,
      opts.map(chip),
      h('span', { class: 'vdiv', 'aria-hidden': 'true' }),
      // 비율·생성 묶음: 귀엽고 밝은 테마에서는 줄이 바뀌어도 한 줄로 같이 움직입니다(다른 테마는 display: contents).
      h('div', { class: 'gen-line' },
        aspectBtns, aspectSelect,
        // 투명 배경을 직접 만들 수 있는 모델(GPT Image 등)을 골랐을 때만 보입니다(PRD F7 보조 방식).
        ctx.transparentSupported() ? h('label', { class: 'check transparent-check', title: '고른 모델 중 투명 배경을 지원하는 모델에만 적용됩니다.' },
          h('input', { type: 'checkbox', 'data-fk': 'transparent', checked: state.transparent, onchange: (e) => actions.setTransparent(e.target.checked) }), '투명 배경') : null,
        h('div', { class: 'gen-area' }, estimateEl, state.view === 'batch' ? null : flowBtn, h('div', { class: 'gen-wrap' }, genReason, genBtn)))));
    syncFinal();
    syncGenerate();
  }

  function tabsEl() {
    const batch = state.view === 'batch';
    const cur = !batch ? 'single' : state.batchTab === 'queue' ? 'queue' : state.batchInput;
    const jobs = ctx.jobList();
    const open = jobs.length ? ctx.jobStats(state.jobId || jobs[0].id) : null;
    const tab = (id, label, onclick) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(cur === id), 'data-fk': `tab:${id}`, onclick,
    }, label);
    return h('div', { class: 'seg', role: 'tablist', 'aria-label': '입력 방식' },
      tab('single', '한 줄', () => actions.setInputMode('single')),
      tab('list', '목록', () => actions.setInputMode('list')),
      tab('csv', 'CSV', () => actions.setInputMode('csv')),
      jobs.length ? tab('queue', open && open.queued + open.running ? `대기열 · ${open.queued + open.running}` : '대기열', () => actions.showQueue()) : null);
  }

  function syncQueue() {
    if (state.view !== 'batch' || state.batchTab !== 'queue') return;
    keepFocus(queueBox, () => renderQueue(queueBox, ctx));
    // 탭의 남은 장 수도 갱신
    const top = el.querySelector('.prompt-top');
    if (top) keepFocus(top, () => top.firstElementChild?.replaceWith(tabsEl()));
  }

  function render() {
    if (input.value !== state.prompt) input.value = state.prompt;
    if (state.view === 'batch' && state.batchTab === 'queue') {
      replace(el, h('div', { class: 'prompt-top' }, tabsEl(), h('span', { class: 'preset-summary' }, '일괄 생성 대기열')), queueBox);
      el.dataset.mode = 'queue';
      syncQueue();
      return;
    }
    if (state.view === 'batch') {
      const csv = state.batchInput === 'csv';
      if (listInput.value !== state.listText) listInput.value = state.listText;
      if (csvInput.value !== state.csvText) csvInput.value = state.csvText;
      replace(el,
        h('div', { class: 'prompt-top' }, tabsEl(), summaryEl, refBox),
        h('label', { class: 'prompt-body' }, csv ? csvInput : listInput),
        csv ? csvTools : null,
        batchInfo,
        engineRow);
      el.dataset.mode = state.batchInput;
      sync();
      return;
    }
    el.dataset.mode = 'single';
    replace(el,
      h('div', { class: 'prompt-top' }, tabsEl(), summaryEl, refBox, clearBtn, finalToggle),
      h('label', { class: 'prompt-body' }, h('span', { class: 'sr-only' }, '프롬프트'), input),
      finalBox,
      engineRow);
    sync();
  }

  return { render, sync, syncGenerate, syncFinal, syncQueue };
}
