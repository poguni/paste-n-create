// 오른쪽 인스펙터 (DESIGN.md 6.6, PRD 10.2). 탭: 정보 · 후처리(배경 제거, 자르기, 크기·맞춤, 형식) · 내보내기(이름 규칙, ZIP, 폴더 저장, 파비콘)

import { h, icon, replace } from '../dom.js';
import { copy } from '../theme.js';
import { fmtUsd, isFreeEngine } from '../cost.js';
import { BG_QUALITY } from '../bgremove.js';
import { CROP_RATIOS, SIZE_PRESETS, FORMATS, cropRect, outSize, exportImage } from '../imageops.js';
import { TOKENS, renderName, QUICK_RULE } from '../naming.js';
import { faviconPreviews } from '../export.js';

const TABS = [['info', '정보'], ['post', '후처리'], ['export', '내보내기']];
const FITS = [['contain', '여백 넣어 맞추기'], ['cover', '잘라서 채우기'], ['stretch', '늘리기']];

export function renderInspector(el, ctx) {
  const { state, actions } = ctx;
  const r = ctx.getResult(state.currentId);
  const starred = state.results.filter((x) => x.starred).length;
  const tab = state.inspTab;

  const tabs = h('div', { class: 'insp-tabs', role: 'tablist', 'aria-label': '선택 이미지 작업' },
    TABS.map(([v, label]) => h('button', {
      type: 'button', role: 'tab', 'data-fk': `tab:${v}`, 'aria-selected': String(tab === v), onclick: () => actions.setInspTab(v),
    }, label)),
    h('span', { class: 'insp-tabs-count num' }, `★ ${starred}`));

  if (!r) {
    replace(el, tabs, h('div', { class: 'insp-body' },
      h('div', { class: 'panel-head insp-head' }, h('h2', { class: 'panel-title' }, copy('inspector')), h('span', { class: 'panel-count' }, `★ ${starred}장`)),
      h('div', { class: 'insp-preview', 'aria-hidden': 'true' }),
      h('p', { class: 'insp-note' }, '결과 카드를 누르면 여기에 크게 보이고, 배경 제거·크기 바꾸기·내보내기를 할 수 있습니다.')));
    return;
  }
  if (tab === 'post') return replace(el, tabs, ...postTab(r, ctx));
  if (tab === 'export') return replace(el, tabs, ...exportTab(r, ctx));
  replace(el, tabs, ...infoTab(r, ctx, starred));
}

// ───────── 정보 ─────────
function infoTab(r, ctx, starred) {
  const { actions } = ctx;
  const done = r.status === 'done';
  const head = h('div', { class: 'panel-head insp-head' },
    h('h2', { class: 'panel-title' }, copy('inspector')),
    h('span', { class: 'panel-count' }, `★ ${starred}장`));
  const preview = h('div', { class: 'insp-preview' },
    // 미리보기를 누르면 [확대]와 같이 화면 전체로 크게 봅니다.
    done ? h('button', { type: 'button', class: 'insp-zoom', 'aria-label': '이미지 크게 보기', title: '눌러서 크게 보기', onclick: () => actions.zoom(r.id) },
      h('img', { src: ctx.urlFor(r), alt: `${r.modelLabel} 결과 미리보기`, draggable: 'false' })) : r.status === 'failed' ? h('span', { class: 'insp-error', role: 'alert' }, r.error)
      : r.status === 'waiting' ? h('span', { class: 'muted' }, 'Flow에서 만든 이미지를 내려받아 격자에 끌어다 놓거나, 이미지를 복사해 Ctrl+V로 붙여 넣으세요.')
        : h('span', { class: 'muted' }, '생성이 끝나면 여기에 보입니다.'));

  const cost = r.engine === 'cloudflare' ? `무료 · 약 ${r.neuronsPerImage || 0}뉴런(추정)`
    : isFreeEngine(r.engine) ? '무료' : r.costUsd == null ? '–' : `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? ' (추정)' : ''}`;
  // 엔진이 지원하지 않는 비율은 가까운 비율로 만듭니다. 원하는 비율은 후처리 탭의 자르기로 맞춥니다.
  const aspectNote = done && r.sentAspect && r.sentAspect !== r.aspect ? ` → ${r.sentAspect} 비율로 생성(후처리에서 자르기)` : '';
  const info = h('dl', { class: 'insp-info' },
    r.name ? [h('dt', null, '이름'), h('dd', null, r.name)] : null,
    h('dt', null, '엔진'), h('dd', null, `${r.provider} · ${r.modelLabel}`),
    r.jobLabel ? [h('dt', null, '작업'), h('dd', null, r.jobLabel)] : null,
    ctx.isOutside(r) ? null : [h('dt', null, '모델 ID'), h('dd', null, r.model)],
    h('dt', null, '크기'), h('dd', { class: 'num' }, done ? `${r.width} × ${r.height}` : '–', r.aspect && !ctx.isOutside(r) ? ` · 요청 비율 ${r.aspect}${aspectNote}` : ''),
    h('dt', null, '시간'), h('dd', { class: 'num' }, r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}초` : '–'),
    h('dt', null, '비용'), h('dd', { class: 'num' }, cost),
    r.refId ? [h('dt', null, '기준 이미지'), h('dd', null, r.refMissing ? '지워져서 없이 보냄' : '함께 보냄')] : null,
    r.bgBlobKey ? [h('dt', null, '배경'), h('dd', null, r.useBg ? '배경 제거본 사용 중' : '원본 사용 중(배경 제거본 있음)')] : null);

  const body = h('div', { class: 'insp-body' },
    head, preview, info,
    h('div', { class: 'insp-divider' }),
    r.finalPrompt ? h('div', { class: 'field' }, '최종 프롬프트', h('div', { class: 'insp-prompt' }, r.finalPrompt)) : null,
    h('div', { class: 'insp-row' },
      r.finalPrompt ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.copyPrompt(r.id) }, icon('copy', 14), '프롬프트 복사') : null,
      done ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.zoom(r.id) }, icon('zoom', 14), '확대') : null,
      // 기준 이미지(PRD F12): 일괄 생성의 화풍을 맞출 때 씁니다.
      done ? h('button', {
        type: 'button', class: 'btn btn-sm', 'aria-pressed': String(ctx.state.refId === r.id),
        title: '이 이미지를 새로 만드는 이미지에 함께 보내 화풍을 맞춥니다(Gemini, 참조 이미지를 받는 OpenRouter 모델).',
        onclick: () => actions.setReference(ctx.state.refId === r.id ? null : r.id),
      }, ctx.state.refId === r.id ? '기준 이미지 해제' : '기준 이미지로') : null));

  const busy = r.status === 'running' || r.status === 'queued' || r.status === 'waiting';
  const foot = h('div', { class: 'insp-foot' },
    h('button', { type: 'button', class: 'btn', disabled: busy || ctx.isOutside(r), title: ctx.isOutside(r) ? '앱 밖에서 만든 이미지는 [다른 엔진으로]를 써 주세요.' : false, onclick: () => actions.regenerate(r.id) }, '다시 생성'),
    h('button', { type: 'button', class: 'btn', disabled: busy || !r.finalPrompt, title: r.finalPrompt ? false : '프롬프트가 없는 이미지는 다시 만들 수 없습니다.', onclick: (e) => otherMenu(e.currentTarget, r, ctx) }, '다른 엔진으로'),
    h('button', { type: 'button', class: 'btn btn-final wide', disabled: !done, onclick: () => actions.download(r.id, { original: true }) }, icon('download', 16), '원본 내려받기'));
  return [body, foot];
}

// ───────── 후처리 ─────────
const kb = (n) => (n < 1024 ? `${n}B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/** 후처리 결과 미리보기(설정·이미지가 바뀔 때만 다시 계산) */
const prev = { key: '', url: '', info: '', busy: false, err: '' };
function previewEl(r, ctx) {
  const recipe = ctx.state.settings.output;
  const key = JSON.stringify([r.id, r.v, recipe]);
  if (prev.key !== key) {
    prev.key = key;
    prev.busy = true;
    prev.err = '';
    (async () => {
      try {
        const out = await exportImage(await ctx.blobOf(r), recipe, r.crop || null);
        if (prev.key !== key) return;
        if (prev.url) URL.revokeObjectURL(prev.url);
        prev.url = URL.createObjectURL(out.blob);
        const fmt = recipe.format === 'original' ? `원본 형식(${out.ext.toUpperCase()})` : FORMATS[recipe.format].label;
        prev.info = `${out.width}×${out.height} · ${fmt} · ${kb(out.blob.size)}`;
      } catch (err) {
        if (prev.key !== key) return;
        if (prev.url) URL.revokeObjectURL(prev.url);
        prev.url = '';
        prev.err = err?.message || '미리보기를 만들지 못했습니다.';
      }
      prev.busy = false;
      ctx.refreshInspector();
    })();
  }
  const src = prev.busy || !prev.url ? ctx.urlFor(r) : prev.url;
  return [
    // 누르면 후처리 결과(자르기·크기·형식 적용)를 크게 봅니다. 계산 중이면 원래 이미지를 보여 줍니다.
    h('div', { class: 'insp-preview', 'data-busy': String(prev.busy) },
      h('button', { type: 'button', class: 'insp-zoom', 'aria-label': '후처리 결과 크게 보기', title: '눌러서 크게 보기', onclick: () => ctx.actions.zoom(r.id, { url: src }) },
        h('img', { src, alt: '후처리 결과 미리보기', draggable: 'false' }))),
    h('p', { class: 'insp-meta num', 'aria-live': 'polite' }, prev.err ? h('span', { class: 'danger' }, prev.err) : prev.busy ? '결과를 계산하는 중…' : `결과 ${prev.info}`),
  ];
}

const section = (title, ...kids) => h('div', { class: 'insp-sec' }, h('h3', { class: 'insp-sec-title' }, title), ...kids);
const segBtns = (label, items, cur, on, fk) => h('div', { class: 'seg seg-wrap', role: 'group', 'aria-label': label },
  items.map(([v, t, title]) => h('button', { type: 'button', 'data-fk': `${fk}:${v}`, title: title || false, 'aria-pressed': String(cur === v), onclick: () => on(v) }, t)));

function postTab(r, ctx) {
  const { state, actions } = ctx;
  const done = r.status === 'done';
  if (!done) return [h('div', { class: 'insp-body' }, h('p', { class: 'insp-note' }, '생성이 끝난 이미지만 후처리할 수 있습니다.'))];
  const o = state.settings.output;
  const q = state.settings.bgQuality;
  const starredDone = state.results.filter((x) => x.starred && x.status === 'done');
  const allDone = state.results.filter((x) => x.status === 'done');
  const need = (list) => list.filter((x) => !x.bgBlobKey && !x.bgStatus).map((x) => x.id);
  const pending = state.results.filter((x) => x.bgStatus).length;

  // 배경 제거
  const bgState = r.bgStatus === 'running' ? (state.bgProgress || '배경을 지우는 중…') : r.bgStatus === 'queued' ? '차례를 기다리는 중…' : '';
  const bg = section('배경 제거',
    r.bgBlobKey ? h('div', { class: 'insp-line' },
      segBtns('보여 줄 판', [['orig', '원본'], ['bg', '배경 제거']], r.useBg ? 'bg' : 'orig', (v) => actions.setUseBg(r.id, v === 'bg'), 'usebg'),
      h('span', { class: 'field-hint' }, '내보내기에는 고른 판이 쓰입니다.')) : null,
    h('div', { class: 'insp-line' }, h('span', { class: 'insp-label' }, '품질'),
      segBtns('배경 제거 품질', Object.entries(BG_QUALITY).map(([k, v]) => [k, v.label, `AI 모델 약 ${v.mb}MB${k === 'fast' ? ' · 가장자리에 얼룩이 남을 수 있음' : ''}`]), q, (v) => actions.setBgQuality(v), 'bgq')),
    h('div', { class: 'insp-row' },
      h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'bg-one', disabled: Boolean(r.bgBlobKey || r.bgStatus), onclick: () => actions.removeBg([r.id]) }, r.bgBlobKey ? '배경 제거됨' : '이 이미지'),
      h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'bg-star', disabled: !need(starredDone).length, onclick: () => actions.removeBg(need(starredDone)) }, `★ ${need(starredDone).length}장`),
      h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'bg-all', disabled: !need(allDone).length, onclick: () => actions.removeBg(need(allDone)) }, `전체 ${need(allDone).length}장`)),
    bgState || pending ? h('p', { class: 'insp-progress', role: 'status' }, h('span', { id: 'insp-bg-progress' }, bgState || state.bgProgress || '배경을 지우는 중…'), pending > 1 ? ` · ${pending}장 남음` : '') : null,
    r.bgError ? h('p', { class: 'field-hint danger' }, r.bgError) : null,
    h('p', { class: 'field-hint' }, `브라우저 안에서 처리해 이미지가 밖으로 나가지 않습니다. 처음 한 번 AI 모델(${BG_QUALITY[q].label} 약 ${BG_QUALITY[q].mb}MB)을 내려받습니다.${r.removeBg === 'yes' ? ' 이 프리셋은 배경 제거를 권합니다.' : ''}`));

  // 자르기
  const crop = r.crop;
  const cropSec = section('자르기',
    h('div', { class: 'insp-line' },
      h('select', { class: 'select select-sm', 'data-fk': 'crop-ratio', 'aria-label': '자르기 비율', onchange: (e) => actions.setCrop(r.id, e.target.value ? { ratio: e.target.value, cx: crop?.cx ?? 0.5, cy: crop?.cy ?? 0.5, scale: crop?.scale ?? 1 } : null) },
        h('option', { value: '' }, '자르지 않음'),
        CROP_RATIOS.map((a) => h('option', { value: a, selected: crop?.ratio === a }, `${a} 비율로 자르기`))),
      r.sentAspect && r.sentAspect !== r.aspect && !crop ? h('button', { type: 'button', class: 'link-btn', onclick: () => actions.setCrop(r.id, { ratio: r.aspect, cx: 0.5, cy: 0.5, scale: 1 }) }, `요청 비율(${r.aspect})로`) : null),
    crop ? cropEditor(r, ctx) : null,
    crop ? h('label', { class: 'insp-line' }, h('span', { class: 'insp-label' }, '영역 크기'),
      h('input', { type: 'range', min: '20', max: '100', step: '1', value: String(Math.round((crop.scale ?? 1) * 100)), 'data-fk': 'crop-scale', onchange: (e) => actions.setCrop(r.id, { ...crop, scale: Number(e.target.value) / 100 }) })) : null,
    h('p', { class: 'field-hint' }, '자르기는 이미지마다 따로 정합니다. 영역을 끌어서 옮기거나 화살표 키로 움직입니다.'));

  // 크기·맞춤·여백
  const sizeKey = `${o.width}x${o.height}`;
  const known = SIZE_PRESETS.some(([w, hh]) => `${w}x${hh}` === sizeKey);
  const num = (fk, label, val, on) => h('label', { class: 'insp-num' }, label,
    h('input', { class: 'input input-sm', type: 'number', min: '0', max: '8192', step: '1', inputmode: 'numeric', 'data-fk': fk, value: val ? String(val) : '', placeholder: '자동', onchange: (e) => on(Math.max(0, Math.round(Number(e.target.value) || 0))) }));
  const size = section('크기·맞춤',
    h('div', { class: 'insp-line' },
      h('select', { class: 'select select-sm', 'data-fk': 'size', 'aria-label': '크기', onchange: (e) => { const [w, hh] = e.target.value.split('x').map(Number); if (Number.isFinite(w)) actions.setRecipe({ width: w, height: hh }); } },
        SIZE_PRESETS.map(([w, hh, label]) => h('option', { value: `${w}x${hh}`, selected: `${w}x${hh}` === sizeKey }, label)),
        known ? null : h('option', { value: 'custom', selected: true }, '직접 입력'))),
    h('div', { class: 'insp-line' },
      num('w', '너비', o.width, (v) => actions.setRecipe({ width: v })),
      num('h', '높이', o.height, (v) => actions.setRecipe({ height: v }))),
    o.width && o.height ? segBtns('맞춤 방식', FITS, o.fit, (v) => actions.setRecipe({ fit: v }), 'fit') : null,
    h('label', { class: 'insp-line' }, h('span', { class: 'insp-label' }, `여백 ${o.padding}%`),
      h('input', { type: 'range', min: '0', max: '30', step: '1', value: String(o.padding), 'data-fk': 'padding', onchange: (e) => actions.setRecipe({ padding: Number(e.target.value) }) })),
    (o.width && o.height && o.fit === 'contain') || o.padding ? h('div', { class: 'insp-line' }, h('span', { class: 'insp-label' }, '여백 색'),
      segBtns('여백 색', [['transparent', '투명'], ['#ffffff', '흰색'], ['#000000', '검은색']], o.fill, (v) => actions.setRecipe({ fill: v }), 'fill'),
      h('input', { type: 'color', class: 'color-input', 'aria-label': '여백 색 직접 고르기', 'data-fk': 'fill-color', value: o.fill === 'transparent' ? '#ffffff' : o.fill, onchange: (e) => actions.setRecipe({ fill: e.target.value }) })) : null);

  // 형식
  const lossy = o.format === 'webp' || o.format === 'jpeg';
  const fmt = section('형식',
    segBtns('형식', Object.entries(FORMATS).map(([k, v]) => [k, v.label]), o.format, (v) => actions.setRecipe({ format: v }), 'fmt'),
    lossy ? h('label', { class: 'insp-line' }, h('span', { class: 'insp-label' }, `품질 ${Math.round(o.quality * 100)}`),
      h('input', { type: 'range', min: '30', max: '100', step: '1', value: String(Math.round(o.quality * 100)), 'data-fk': 'quality', onchange: (e) => actions.setRecipe({ quality: Number(e.target.value) / 100 }) })) : null,
    o.format === 'jpeg' ? h('label', { class: 'insp-line' }, h('span', { class: 'insp-label' }, '투명 영역 색'),
      h('input', { type: 'color', class: 'color-input', 'data-fk': 'jpeg-bg', value: o.jpegBg, onchange: (e) => actions.setRecipe({ jpegBg: e.target.value }) })) : null,
    o.format === 'ico' ? h('p', { class: 'field-hint' }, 'ICO에는 16·32·48px을 담습니다(256px 이하로 크기를 정하면 그 크기도). 파비콘 세트는 내보내기 탭에 있습니다.') : null);

  const body = h('div', { class: 'insp-body' },
    ...previewEl(r, ctx),
    bg, cropSec, size, fmt,
    h('p', { class: 'field-hint' }, '크기·여백·형식은 내보내는 모든 이미지에 똑같이 적용됩니다.'));
  const foot = h('div', { class: 'insp-foot' },
    h('button', { type: 'button', class: 'btn btn-final wide', disabled: Boolean(state.exporting), title: `파일 이름: ${QUICK_RULE.replace('{date}', '날짜').replace('{index}', '번호')}.확장자`, onclick: () => actions.exportFiles('download', { target: 'current', rule: QUICK_RULE }) }, icon('download', 16), state.exporting || '이 이미지 내려받기'),
    h('button', { type: 'button', class: 'btn wide', onclick: () => actions.setInspTab('export') }, '이름 규칙·폴더 저장 →'));
  return [body, foot];
}

/** 비율을 고정한 자르기 영역을 끌어서 옮깁니다. */
function cropEditor(r, ctx) {
  const W = r.width || 1;
  const H = r.height || 1;
  let crop = { ...r.crop };
  const rect = h('div', { class: 'crop-rect', tabindex: '0', role: 'slider', 'aria-label': '자르기 영역(화살표 키로 이동)', 'data-fk': 'crop-rect' });
  const box = h('div', { class: 'crop-box', style: `aspect-ratio:${W}/${H};width:min(100%, ${Math.round((200 * W) / H)}px)` }, h('img', { src: ctx.urlFor(r), alt: '', draggable: 'false' }), rect);
  const place = () => {
    const c = cropRect(W, H, crop);
    Object.assign(rect.style, { left: `${(c.x / W) * 100}%`, top: `${(c.y / H) * 100}%`, width: `${(c.w / W) * 100}%`, height: `${(c.h / H) * 100}%` });
    return c;
  };
  // 범위를 벗어난 중심값은 실제 영역 중심으로 바꿔 저장합니다.
  const commit = () => { const c = place(); ctx.actions.setCrop(r.id, { ...crop, cx: (c.x + c.w / 2) / W, cy: (c.y + c.h / 2) / H }); };
  place();
  rect.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    rect.setPointerCapture(e.pointerId);
    const b = box.getBoundingClientRect();
    const c0 = cropRect(W, H, crop);
    const start = { x: e.clientX, y: e.clientY, cx: (c0.x + c0.w / 2) / W, cy: (c0.y + c0.h / 2) / H };
    const move = (ev) => { crop = { ...crop, cx: start.cx + (ev.clientX - start.x) / b.width, cy: start.cy + (ev.clientY - start.y) / b.height }; place(); };
    const up = () => {
      rect.removeEventListener('pointermove', move); rect.removeEventListener('pointerup', up); rect.removeEventListener('pointercancel', up);
      const c = cropRect(W, H, crop);
      if (c.x !== c0.x || c.y !== c0.y) commit(); // 누르기만 했으면 저장하지 않습니다.
    };
    rect.addEventListener('pointermove', move);
    rect.addEventListener('pointerup', up);
    rect.addEventListener('pointercancel', up);
  });
  rect.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
    if (!d) return;
    e.preventDefault();
    const c = cropRect(W, H, crop);
    crop = { ...crop, cx: (c.x + c.w / 2) / W + d[0], cy: (c.y + c.h / 2) / H + d[1] };
    commit();
  });
  return box;
}

// ───────── 내보내기 ─────────
const fav = { key: '', urls: [], busy: false };

/** 세션을 비울 때 미리보기 이미지를 정리합니다. */
export function clearPreviewCache() {
  if (prev.url) URL.revokeObjectURL(prev.url);
  Object.assign(prev, { key: '', url: '', info: '', busy: false, err: '' });
  for (const u of fav.urls) URL.revokeObjectURL(u.url);
  Object.assign(fav, { key: '', urls: [], busy: false });
}
function faviconPreviewEl(r, ctx) {
  const pad = ctx.state.settings.output.padding;
  const key = JSON.stringify([r.id, r.v, pad]);
  if (fav.key !== key) {
    fav.key = key;
    fav.busy = true;
    (async () => {
      try {
        const list = await faviconPreviews(await ctx.blobOf(r), r.crop || null, pad);
        if (fav.key !== key) return;
        for (const u of fav.urls) URL.revokeObjectURL(u.url);
        fav.urls = list.map((x) => ({ size: x.size, url: URL.createObjectURL(x.blob) }));
      } catch {
        if (fav.key === key) { for (const u of fav.urls) URL.revokeObjectURL(u.url); fav.urls = []; }
      }
      fav.busy = false;
      ctx.refreshInspector();
    })();
  }
  return h('div', { class: 'fav-preview', 'aria-label': '실제 크기 미리보기' },
    fav.busy ? h('span', { class: 'field-hint' }, '미리보기를 만드는 중…')
      : fav.urls.map((u) => h('figure', { class: 'fav-item' }, h('img', { src: u.url, width: u.size, height: u.size, alt: `${u.size}px` }), h('figcaption', { class: 'num' }, `${u.size}`))));
}

function exportTab(r, ctx) {
  const { state, actions } = ctx;
  const ex = state.settings.export;
  const o = state.settings.output;
  const f = state.settings.favicon;
  const n = { current: actions.exportCount('current'), starred: actions.exportCount('starred'), all: actions.exportCount('all') };
  const count = n[ex.target];
  const text = (fk, label, val, on, attrs = {}) => h('label', { class: 'field' }, label,
    h('input', { class: 'input input-sm', 'data-fk': fk, value: val, spellcheck: 'false', autocomplete: 'off', oninput: (e) => on(e.target.value, false), onchange: (e) => on(e.target.value, true), ...attrs }));

  // 파일 이름 미리보기(첫 번째 대상 기준)
  const first = (ex.target === 'current' ? r : null) || state.results.filter((x) => x.status === 'done' && (ex.target === 'all' || x.starred)).sort((a, b) => a.createdAt - b.createdAt)[0];
  let sample = '';
  if (first?.status === 'done') {
    const c = cropRect(first.width, first.height, first.crop);
    const s = o.format === 'ico' ? { w: 48, h: 48 } : outSize(c.w, c.h, o);
    const ext = o.format === 'original' ? (first.useBg && first.bgBlobKey ? 'png' : first.mime === 'image/jpeg' ? 'jpg' : (first.mime.split('/')[1] || 'png')) : FORMATS[o.format].ext;
    const p = state.presets.find((x) => x.id === first.presetId) || { id: first.presetId || '', name: '' };
    sample = `${renderName(ex.rule, { project: ex.project, preset: ex.slug ? p.id : p.name || p.id, name: first.name || first.prompt || p.id, index: ctx.exportIndex(first), engine: first.modelLabel, w: s.w, h: s.h }, ex)}.${ext}`;
  }

  const target = section('대상',
    segBtns('내보낼 대상', [['current', `이 이미지 ${n.current}`], ['starred', `★ ${n.starred}장`], ['all', `전체 ${n.all}장`]], ex.target, (v) => actions.setExport({ target: v }), 'target'),
    h('p', { class: 'field-hint' }, '후처리 탭의 크기·여백·형식과 이미지마다 정한 자르기·배경 제거가 적용됩니다.'));

  const naming = section('이름 규칙',
    text('project', '프로젝트 이름', ex.project, (v, commit) => actions.setExport({ project: v }, { render: commit })),
    text('rule', '규칙', ex.rule, (v, commit) => actions.setExport({ rule: v }, { render: commit })),
    h('div', { class: 'token-row', role: 'group', 'aria-label': '토큰 넣기' },
      TOKENS.map((t) => h('button', { type: 'button', class: 'token-btn', 'data-fk': `tok:${t}`, onclick: () => actions.setExport({ rule: `${ex.rule}${/[_\-.]$/.test(ex.rule) || !ex.rule ? '' : '_'}${t}` }) }, t))),
    h('div', { class: 'insp-line' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-fk': 'slug', checked: ex.slug, onchange: (e) => actions.setExport({ slug: e.target.checked }) }), '영문 소문자·밑줄로 바꾸기'),
      h('label', { class: 'check' }, '번호',
        h('select', { class: 'select select-xs', 'data-fk': 'digits', 'aria-label': '번호 자릿수', onchange: (e) => actions.setExport({ digits: Number(e.target.value) }) },
          [1, 2, 3, 4, 5].map((d) => h('option', { value: String(d), selected: ex.digits === d }, '0'.repeat(d - 1) + '1'))))),
    ex.slug ? h('p', { class: 'field-hint' }, '한글은 빠집니다. 한글 이름을 쓰려면 위 칸을 끄세요.') : null,
    sample ? h('p', { class: 'insp-sample num', title: sample }, '예: ', h('b', null, sample)) : null,
    h('div', { class: 'insp-line' },
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-fk': 'csv', checked: ex.promptsCsv, onchange: (e) => actions.setExport({ promptsCsv: e.target.checked }) }), 'prompts.csv 함께 저장'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-fk': 'overwrite', checked: ex.overwrite, onchange: (e) => actions.setExport({ overwrite: e.target.checked }) }), '같은 이름 덮어쓰기')),
    h('p', { class: 'field-hint' }, ex.overwrite ? '폴더에 같은 이름이 있으면 덮어씁니다.' : '같은 이름이 있으면 덮어쓰지 않고 _2를 붙입니다. 번호는 만든 순서대로 이미지마다 정해집니다. prompts.csv는 여러 장을 ZIP이나 폴더로 보낼 때 들어갑니다.'));

  const can = ctx.canPickFolder();
  const folder = section('프로젝트 폴더',
    !can ? h('p', { class: 'field-hint' }, '이 브라우저는 폴더에 바로 저장하지 못합니다. Chrome이나 Edge에서 쓰거나 ZIP으로 받아 주세요.')
      : state.folder ? h('div', { class: 'insp-line' }, h('span', { class: 'folder-name' }, icon('image', 14), state.folder.name),
        h('button', { type: 'button', class: 'link-btn', onclick: () => actions.chooseFolder() }, '바꾸기'),
        h('button', { type: 'button', class: 'link-btn', onclick: () => actions.disconnectFolder() }, '연결 끊기'))
        : h('div', { class: 'insp-line' }, h('span', { class: 'field-hint' }, '아직 연결하지 않았습니다.'), h('button', { type: 'button', class: 'link-btn', onclick: () => actions.chooseFolder() }, '폴더 연결')),
    can ? h('p', { class: 'field-hint' }, '프로젝트의 이미지 폴더(예: my-app/assets/images)를 한 번 연결하면 기억합니다. 다음에는 접근 권한만 다시 묻습니다.') : null);

  const favSec = r.status === 'done' ? section('파비콘 세트',
    faviconPreviewEl(r, ctx),
    h('div', { class: 'insp-line' },
      text('fav-name', '앱 이름', f.name, (v, commit) => actions.setFavicon({ name: v }, { render: commit }), { placeholder: ex.project || 'My App' })),
    h('div', { class: 'insp-line' },
      h('label', { class: 'check' }, '테마 색', h('input', { type: 'color', class: 'color-input', 'data-fk': 'fav-theme', value: f.themeColor, onchange: (e) => actions.setFavicon({ themeColor: e.target.value }) })),
      h('label', { class: 'check' }, '애플 아이콘 배경', h('input', { type: 'color', class: 'color-input', 'data-fk': 'fav-apple', value: f.appleBg, onchange: (e) => actions.setFavicon({ appleBg: e.target.value }) }))),
    h('button', { type: 'button', class: 'btn btn-sm', disabled: Boolean(state.exporting), onclick: () => actions.faviconSet(r.id) }, icon('download', 14), '파비콘 세트 ZIP'),
    h('p', { class: 'field-hint' }, 'favicon.ico(16·32·48), PNG 5종, site.webmanifest, <head>에 붙일 코드가 들어갑니다. 이 이미지의 자르기·배경 제거와 후처리 여백이 적용됩니다.')) : null;

  const body = h('div', { class: 'insp-body' }, target, naming, folder, favSec,
    state.exporting ? h('p', { class: 'insp-progress', role: 'status' }, state.exporting) : null);
  const zip = count > 1;
  const foot = h('div', { class: 'insp-foot' },
    h('button', { type: 'button', class: 'btn wide', disabled: !count || Boolean(state.exporting), onclick: () => actions.exportFiles('download') }, icon('download', 16), zip ? `ZIP으로 내려받기 · ${count}장` : '내려받기'),
    h('button', { type: 'button', class: 'btn btn-final wide', disabled: !count || !can || Boolean(state.exporting), onclick: () => actions.exportFiles('folder') },
      state.folder ? `"${state.folder.name}"에 저장 · ${count}장` : `프로젝트 폴더에 저장 · ${count}장`));
  return [body, foot];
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
