// 프리셋 추가·편집 대화상자 (PRD F5). 결과: { action: 'save', preset } | { action: 'delete' | 'duplicate' } | null(취소)

import { h, replace } from '../dom.js';
import { ASPECTS } from '../settings.js';
import { composePrompt } from '../presets.js';

const REMOVE_BG = [['no', '하지 않음'], ['optional', '선택(물어봄)'], ['yes', '기본으로 제거']];

export function openPresetDialog({ preset, isNew, canDelete }) {
  const dlg = h('dialog', { class: 'dlg preset-dlg', 'aria-labelledby': 'preset-dlg-title' });
  document.body.append(dlg);

  const field = (label, control, hint) => h('label', { class: 'field' }, label, control, hint ? h('small', { class: 'field-hint' }, hint) : null);
  const name = h('input', { class: 'input', value: preset.name, maxlength: '40', required: true, placeholder: '예: 우리 반 캐릭터' });
  const summary = h('input', { class: 'input', value: preset.summary, maxlength: '80', placeholder: '목록에 보일 짧은 설명(한국어)' });
  const template = h('textarea', { class: 'input preset-template', rows: '4', maxlength: '2000', required: true, spellcheck: 'false' }, preset.template);
  const aspect = h('select', { class: 'select' }, ASPECTS.map((a) => h('option', { value: a, selected: a === preset.aspect }, a)));
  const removeBg = h('select', { class: 'select' }, REMOVE_BG.map(([v, t]) => h('option', { value: v, selected: v === preset.removeBg }, t)));
  const colorA = h('input', { type: 'color', value: preset.swatch[0], 'aria-label': '견본 색 1' });
  const colorB = h('input', { type: 'color', value: preset.swatch[1], 'aria-label': '견본 색 2' });
  const preview = h('div', { class: 'preset-preview' });
  const msg = h('div', { class: 'key-msg', role: 'alert' });

  const syncPreview = () => {
    replace(preview, h('b', null, '미리보기 '), composePrompt({ template: template.value.trim() }, '웃는 물방울 캐릭터') || '–');
  };
  template.addEventListener('input', syncPreview);
  syncPreview();

  let result = null;
  const done = (r) => { result = r; dlg.close(); };

  function save() {
    const t = template.value.trim();
    if (!name.value.trim()) { msg.textContent = '이름을 넣어 주세요.'; name.focus(); return; }
    if (!t) { msg.textContent = '템플릿을 넣어 주세요.'; template.focus(); return; }
    done({ action: 'save', preset: {
      name: name.value.trim(), summary: summary.value.trim(), template: t,
      aspect: aspect.value, removeBg: removeBg.value, swatch: [colorA.value, colorB.value],
    } });
  }

  dlg.append(h('form', { method: 'dialog', class: 'dlg-inner', onsubmit: (e) => { e.preventDefault(); save(); } },
    h('h2', { class: 'dlg-title', id: 'preset-dlg-title' }, isNew ? '새 프리셋' : '프리셋 편집'),
    field('이름', name),
    field('설명', summary),
    field('템플릿(영어 권장)', template, '{subject} 자리에 입력한 대상이 들어갑니다. {subject}가 없으면 문장 뒤에 붙입니다.'),
    preview,
    h('div', { class: 'form-row' },
      field('권장 비율', aspect),
      field('배경 제거(M4에서 사용)', removeBg),
      h('div', { class: 'field' }, '견본 색', h('span', { class: 'color-pair' }, colorA, colorB))),
    msg,
    h('div', { class: 'dlg-actions' },
      !isNew ? h('button', { type: 'button', class: 'btn', onclick: () => done({ action: 'duplicate' }) }, '복제') : null,
      !isNew && canDelete ? h('button', { type: 'button', class: 'btn btn-danger', onclick: () => done({ action: 'delete' }) }, '삭제') : null,
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, '취소'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, isNew ? '만들기' : '저장'))));

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); }, { once: true });
    dlg.showModal();
    name.focus();
  });
}
