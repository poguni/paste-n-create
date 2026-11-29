// 일괄 생성 입력 해석과 작업 계획 (PRD F1 목록·CSV 모드, F4, 8.3). DOM 없는 순수 함수입니다.

import { ASPECTS } from './settings.js';
import { composePrompt } from './presets.js';

export const MAX_ITEMS = 500;
const RAW_PRESET = new Set(['-', 'none', '없음', 'raw']);

/** 파일 이름에 쓰기 좋은 이름. 비면 'item' */
export function slugName(s) {
  const t = String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().replace(/\s+/g, '_').slice(0, 60);
  return t || 'item';
}

/**
 * 목록 모드: 줄마다 프롬프트(또는 대상) 하나. "이름 | 설명"이면 둘로 나눕니다. 빈 줄과 #으로 시작하는 줄은 건너뜁니다.
 * @returns {{ items: {name, prompt, line}[], errors: string[] }}
 */
export function parseList(text) {
  const items = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const bar = line.indexOf('|');
    const name = bar >= 0 ? line.slice(0, bar).trim() : '';
    const prompt = bar >= 0 ? line.slice(bar + 1).trim() : line;
    if (!prompt) { errors.push(`${i + 1}번째 줄: "|" 뒤에 설명이 없습니다.`); return; }
    items.push({ name: slugName(name || prompt), prompt, line: i + 1 });
  });
  return limit(items, errors);
}

function limit(items, errors) {
  if (items.length > MAX_ITEMS) {
    errors.push(`한 번에 ${MAX_ITEMS}개까지 넣을 수 있어 ${items.length - MAX_ITEMS}개는 뺐습니다.`);
    return { items: items.slice(0, MAX_ITEMS), errors };
  }
  return { items, errors };
}

/** RFC 4180 방식 CSV 읽기(따옴표 안 쉼표·줄바꿈·"" 지원). 쉼표 대신 탭으로 구분된 표(스프레드시트 붙여 넣기)도 받습니다. */
export function parseCsvRows(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const sep = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

const COLS = ['name', 'prompt', 'preset', 'engine', 'aspect', 'remove_bg'];

/**
 * CSV 모드. 첫 줄은 열 이름(name, prompt 필수 / preset, engine, aspect, remove_bg 선택).
 * @returns {{ items: {name, prompt, preset, engine, aspect, removeBg, line}[], errors: string[] }}
 */
export function parseCsv(text) {
  const rows = parseCsvRows(text);
  const errors = [];
  if (!rows.length) return { items: [], errors };
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const idx = Object.fromEntries(COLS.map((c) => [c, head.indexOf(c)]));
  if (idx.prompt < 0) {
    return { items: [], errors: ['첫 줄에 열 이름이 필요합니다. 예: name,prompt,preset,engine,aspect,remove_bg (name과 prompt는 꼭 있어야 합니다)'] };
  }
  const unknown = head.filter((h) => h && !COLS.includes(h));
  if (unknown.length) errors.push(`모르는 열은 무시합니다: ${unknown.join(', ')}`);
  const items = [];
  rows.slice(1).forEach((r, i) => {
    const get = (c) => (idx[c] >= 0 ? String(r[idx[c]] ?? '').trim() : '');
    const line = i + 2;
    const prompt = get('prompt');
    if (!prompt) { errors.push(`${line}번째 줄: prompt가 비어 있어 건너뜁니다.`); return; }
    const aspect = get('aspect');
    if (aspect && !ASPECTS.includes(aspect)) errors.push(`${line}번째 줄: 비율 "${aspect}"는 지원하지 않아 기본 비율을 씁니다(${ASPECTS.join(', ')}).`);
    const rb = get('remove_bg').toLowerCase();
    items.push({
      name: slugName(get('name') || prompt),
      prompt,
      preset: get('preset'),
      engine: get('engine'),
      aspect: ASPECTS.includes(aspect) ? aspect : '',
      removeBg: ['yes', 'y', 'true', '1', '예'].includes(rb) ? 'yes' : ['no', 'n', 'false', '0', '아니요'].includes(rb) ? 'no' : '',
      line,
    });
  });
  return limit(items, errors);
}

/** CSV의 preset 칸(이름 또는 ID)으로 프리셋을 찾습니다. '-'·'없음'이면 템플릿 없이 그대로 보냅니다. */
export function resolvePreset(value, presets) {
  const v = String(value ?? '').trim();
  if (!v) return { preset: null, raw: false, ok: true };
  if (RAW_PRESET.has(v.toLowerCase())) return { preset: null, raw: true, ok: true };
  const low = v.toLowerCase();
  const p = presets.find((x) => x.id.toLowerCase() === low || x.name.toLowerCase() === low);
  return { preset: p || null, raw: false, ok: Boolean(p) };
}

/**
 * CSV의 engine 칸으로 엔진 선택지를 찾습니다. 선택지 key, 모델 ID, 표시 이름, 또는 엔진 종류
 * (openrouter·openrouter-free·gemini·gemini-batch·cloudflare)를 받습니다. 종류만 쓰면 그 종류의 첫 선택지입니다.
 */
export function resolveEngine(value, options) {
  const v = String(value ?? '').trim().toLowerCase();
  if (!v) return null;
  return options.find((o) => o.key.toLowerCase() === v)
    || options.find((o) => o.model.toLowerCase() === v)
    || options.find((o) => o.label.toLowerCase() === v)
    || options.find((o) => o.engine === v)
    || null;
}

/**
 * 항목 × 엔진 × 장 수 작업 계획을 만듭니다.
 * picks: 화면에서 고른 엔진 [{...option, count}], options: 모든 엔진 선택지(CSV engine 칸 해석용)
 * @returns {{ plan: {item, name, prompt, finalPrompt, presetId, aspect, removeBg, opt, count}[], warnings: string[] }}
 */
export function buildPlan({ items, picks, options, presets, preset, aspect, counts = {} }) {
  const plan = [];
  const warnings = [];
  const missing = new Set();
  for (const it of items) {
    const rp = resolvePreset(it.preset, presets);
    if (!rp.ok) missing.add(it.preset);
    const p = rp.raw ? null : rp.preset || preset;
    const finalPrompt = rp.raw ? it.prompt : composePrompt(p, it.prompt);
    const asp = it.aspect || (rp.preset ? rp.preset.aspect : aspect);
    const removeBg = it.removeBg || p?.removeBg || 'no';
    let engines = picks;
    if (it.engine) {
      const o = resolveEngine(it.engine, options);
      if (!o) { warnings.push(`${it.line}번째 줄: 엔진 "${it.engine}"을(를) 찾지 못해 건너뜁니다.`); continue; }
      if (o.disabled) { warnings.push(`${it.line}번째 줄: ${o.label}은(는) 지금 쓸 수 없어 건너뜁니다(${o.note || '사용 안 함'}).`); continue; }
      engines = [{ ...o, count: counts[o.key] || 1 }];
    }
    for (const o of engines) {
      plan.push({ item: it, name: it.name, prompt: it.prompt, finalPrompt, presetId: rp.raw ? 'raw' : p?.id || '', aspect: asp, removeBg, opt: o, count: o.count });
    }
  }
  if (missing.size) warnings.push(`프리셋을 찾지 못해 화면에서 고른 프리셋을 썼습니다: ${[...missing].join(', ')}`);
  return { plan, warnings };
}

/** 계획 전체의 엔진별 장 수 */
export function planPicks(plan) {
  const by = new Map();
  for (const p of plan) {
    const cur = by.get(p.opt.key) || { ...p.opt, count: 0 };
    cur.count += p.count;
    by.set(p.opt.key, cur);
  }
  return [...by.values()];
}
