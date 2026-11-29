// 이름 규칙 (PRD F10). 순수 함수라 node --test로 확인합니다(tests/export.test.js).
// 토큰: {project} {preset} {name} {index} {engine} {w} {h} {date}. 예: {project}_{name}_{index} → eco_dragonfly_001.webp

export const DEFAULT_RULE = '{project}_{name}_{index}';
/** 낱장을 바로 내려받을 때의 짧은 이름(후처리 탭 버튼, 카드 내려받기). 예: PastenCreate_20261129_03.webp */
export const QUICK_RULE = 'PastenCreate_{date}_{index}';
export const TOKENS = Object.freeze(['{project}', '{preset}', '{name}', '{index}', '{engine}', '{w}x{h}', '{date}']);

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f\u007f]+/g;
const SEP = /([_\-.])[_\-.]+/g; // 연속된 구분자
const EDGE = /^[_\-.\s]+|[_\-.\s]+$/g; // 앞뒤 구분자

/** 날짜 토큰: 내 컴퓨터 시각 기준 YYYYMMDD */
export function dateToken(d = new Date()) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 글자를 파일 이름에 맞게 다듬습니다.
 * slug: 영문 소문자·숫자·밑줄·하이픈·점만 남깁니다(한글 등은 빠짐). 아니면 파일 이름에 못 쓰는 글자만 빼고 공백을 밑줄로 바꿉니다.
 */
export function cleanPart(v, slug) {
  let s = String(v ?? '').normalize('NFC');
  s = slug ? s.toLowerCase().replace(/[^a-z0-9_\-.]+/g, '_') : s.replace(ILLEGAL, '_').replace(/\s+/g, '_');
  return s.replace(SEP, '$1').replace(EDGE, '');
}

/**
 * 규칙에 값을 넣어 확장자 없는 이름을 만듭니다. 값이 비어 생긴 연속 구분자는 하나로 줄입니다.
 * @param {string} rule
 * @param {{project, preset, name, index, engine, w, h, date}} v
 * @param {{ slug?: boolean, digits?: number }} opts
 */
export function renderName(rule, v, { slug = true, digits = 3 } = {}) {
  const num = (x) => String(Math.round(Number(x) || 0) || '');
  const w = num(v.w);
  const hh = num(v.h);
  const out = String(rule || DEFAULT_RULE)
    .replaceAll('{w}x{h}', w && hh ? `${w}x${hh}` : '')
    .replace(/\{(project|preset|name|index|engine|w|h|date)\}/g, (m, k) => {
      if (k === 'index') return String(Math.max(0, Math.round(Number(v.index) || 0))).padStart(Math.min(6, Math.max(1, Math.round(digits) || 3)), '0');
      if (k === 'w') return w;
      if (k === 'h') return hh;
      if (k === 'date') return v.date || dateToken();
      return cleanPart(v[k], slug);
    })
    .replace(/[{}]/g, '');
  return (cleanPart(out, slug) || 'image').slice(0, 120).replace(EDGE, '');
}

/** 확장자를 붙이고, 이미 쓴 이름이면 _2, _3 …을 붙입니다(대소문자 무시). taken에 새 이름을 넣습니다. */
export function uniqueName(base, ext, taken) {
  const e = ext ? `.${ext}` : '';
  const has = (n) => taken.has(n.toLowerCase());
  let name = `${base}${e}`;
  for (let i = 2; has(name); i++) name = `${base}_${i}${e}`;
  taken.add(name.toLowerCase());
  return name;
}

/** RFC 4180 CSV 한 칸 */
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // 엑셀이 수식으로 실행하지 않도록 =, +, -, @ 등으로 시작하는 글자 앞에 '를 붙입니다(숫자는 그대로).
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const PROMPTS_CSV_COLUMNS = Object.freeze(['file', 'name', 'prompt', 'final_prompt', 'preset', 'engine', 'model', 'cost_usd', 'width', 'height']);

/** prompts.csv 내용(엑셀에서 한글이 깨지지 않게 BOM 포함) */
export function promptsCsv(rows) {
  const lines = [PROMPTS_CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(PROMPTS_CSV_COLUMNS.map((c) => csvCell(r[c])).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}
