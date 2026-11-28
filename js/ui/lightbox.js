// 확대 보기 (PRD F3, 10.2): 1장 크게 보기, ★ 2~4장 나란히 보기, 배경 색 전환. Esc로 닫기

import { h, icon, replace } from '../dom.js';
import { fmtUsd, isFreeEngine } from '../cost.js';

export function openLightbox({ items, urlFor, bg = 'checker' }) {
  const dlg = h('dialog', { class: 'lightbox', 'aria-labelledby': 'lb-title' });
  document.body.append(dlg);
  let bgNow = bg;
  const stage = h('div', { class: 'lb-stage' });

  const cap = (r) => [
    r.modelLabel,
    r.width ? `${r.width}×${r.height}` : '',
    isFreeEngine(r.engine) ? '무료' : `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? '(추정)' : ''}`,
    r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}초` : '',
  ].filter(Boolean).join(' · ');

  function draw() {
    stage.dataset.bg = bgNow;
    replace(stage, items.map((r) => h('figure', { class: 'lb-item', style: 'margin:0' },
      h('div', { class: 'lb-media' }, h('img', { src: urlFor(r), alt: `${r.modelLabel} 결과: ${r.prompt}` })),
      h('figcaption', { class: 'lb-cap' }, cap(r)))));
    for (const b of dlg.querySelectorAll('.bg-btn')) b.setAttribute('aria-pressed', String(b.dataset.bg === bgNow));
  }

  const bgBtn = (v, label) => h('button', { type: 'button', class: 'bg-btn', dataset: { bg: v }, 'aria-label': label, title: label, onclick: () => { bgNow = v; draw(); } });

  dlg.append(h('div', { class: 'lb-inner' },
    h('div', { class: 'lb-head' },
      h('h2', { class: 'lb-title', id: 'lb-title' }, items.length > 1 ? `나란히 보기 · ${items.length}장` : '확대 보기'),
      h('div', { class: 'bg-switch', role: 'group', 'aria-label': '배경 색' }, bgBtn('checker', '체커보드 배경'), bgBtn('white', '흰 배경'), bgBtn('black', '검은 배경')),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '닫기', onclick: () => dlg.close() }, icon('close', 18))),
    stage));

  dlg.addEventListener('close', () => dlg.remove(), { once: true });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  draw();
  dlg.showModal();
}
