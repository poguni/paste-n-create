// 내보내기 (PRD F9, F10): 개별 다운로드, ZIP, 프로젝트 폴더 저장(File System Access API), 파비콘 세트.

import { renderName, uniqueName, promptsCsv, dateToken } from './naming.js';
import { makeZip } from './zip.js';
import { exportImage, renderCanvas, canvasToBlob } from './imageops.js';
import { buildIco, ICO_SIZES, FAVICON_PNGS, webManifest, faviconSnippet, safeColor } from './favicon.js';
import { db } from './store.js';

export const canPickFolder = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

/** 파일 여러 개를 ZIP Blob으로 묶습니다. files: [{ name, blob }] */
export async function zipBlob(files) {
  const list = [];
  for (const f of files) list.push({ name: f.name, data: await bytesOf(f.blob) });
  return new Blob([makeZip(list)], { type: 'application/zip' });
}

/**
 * 내보낼 파일을 만듭니다. 이름은 규칙대로 짓고 같은 이름은 _2를 붙입니다.
 * @param {object[]} list 결과
 * @param {object} o
 * @param {(r) => Promise<Blob>} o.sourceOf 원본 또는 배경 제거본
 * @param {object} o.recipe 후처리 설정
 * @param {object} o.naming { project, rule, slug, digits }
 * @param {(r) => {id, name}} o.presetOf
 * @param {Set<string>} [o.taken] 이미 있는 이름(소문자)
 * @param {(done, total) => void} [o.onProgress]
 * @param {(r) => number} [o.indexOf] {index} 번호(없으면 목록 순서)
 */
export async function buildExportFiles(list, { sourceOf, recipe, naming, presetOf, taken = new Set(), onProgress, withCsv = false, indexOf = null }) {
  const files = [];
  const rows = [];
  const date = dateToken();
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const src = await sourceOf(r);
    const out = await exportImage(src, recipe, r.crop || null);
    const p = presetOf(r);
    const base = renderName(naming.rule, {
      project: naming.project,
      preset: naming.slug ? p?.id : p?.name || p?.id,
      name: r.name || r.prompt || p?.id,
      index: indexOf ? indexOf(r) : i + 1,
      engine: r.modelLabel,
      w: out.width,
      h: out.height,
      date,
    }, { slug: naming.slug, digits: naming.digits });
    const name = uniqueName(base, out.ext, taken);
    files.push({ name, blob: out.blob });
    rows.push({ file: name, name: r.name, prompt: r.prompt, final_prompt: r.finalPrompt, preset: p?.name || r.presetId, engine: r.provider, model: r.model, cost_usd: r.costUsd ?? '', width: out.width, height: out.height });
    onProgress?.(i + 1, list.length);
  }
  if (withCsv) files.push({ name: uniqueName('prompts', 'csv', taken), blob: new Blob([promptsCsv(rows)], { type: 'text/csv' }) });
  return files;
}

// ───────── 프로젝트 폴더 ─────────

const HANDLE_KEY = 'project-folder';
// 폴더마다 따로 기억합니다. 프로젝트 폴더(저장, 쓰기)와 Flow 폴더(감시, 읽기)
export const FOLDERS = Object.freeze({
  project: { key: HANDLE_KEY, id: 'pnc-project', mode: 'readwrite' },
  flow: { key: 'flow-folder', id: 'pnc-flow', mode: 'read' },
});

export async function savedFolder(kind = 'project') {
  if (!canPickFolder()) return null;
  try { return (await db.getHandle(FOLDERS[kind].key)) || null; } catch { return null; }
}

/** 사용자 동작(버튼 클릭) 안에서 불러야 합니다. 고르지 않으면 null */
export async function pickFolder(kind = 'project') {
  const f = FOLDERS[kind];
  try {
    const handle = await window.showDirectoryPicker({ id: f.id, mode: f.mode });
    await db.putHandle(f.key, handle).catch(() => {});
    return handle;
  } catch (err) {
    if (err?.name === 'AbortError') return null;
    throw err;
  }
}

export const forgetFolder = (kind = 'project') => db.deleteHandle(FOLDERS[kind].key).catch(() => {});

/** 읽기 권한이 이미 있는지(묻지 않음). 새로 고친 뒤 자동으로 감시를 다시 시작할 때 씁니다. */
export async function hasPermission(handle, mode = 'read') {
  try { return (await handle.queryPermission?.({ mode })) === 'granted'; } catch { return false; }
}

/** 권한을 확인하고 없으면 묻습니다(사용자 동작 안에서). */
export async function ensurePermission(handle, mode = 'read') {
  if (await hasPermission(handle, mode)) return true;
  return (await handle.requestPermission?.({ mode })) === 'granted';
}

/** 쓰기 권한을 확인하고 없으면 묻습니다(사용자 동작 안에서). */
export const ensureWritable = (handle) => ensurePermission(handle, 'readwrite');

/** 폴더에 이미 있는 파일 이름(소문자) */
export async function existingNames(handle) {
  const s = new Set();
  for await (const [name, h] of handle.entries()) if (h.kind === 'file') s.add(name.toLowerCase());
  return s;
}

export async function writeFiles(handle, files) {
  for (const f of files) {
    const fh = await handle.getFileHandle(f.name, { create: true });
    const w = await fh.createWritable();
    try { await w.write(f.blob); } finally { await w.close(); }
  }
}

// ───────── 파비콘 세트 ─────────

/**
 * @param {Blob} src
 * @param {object|null} crop
 * @param {{ name, themeColor, appleBg, padding }} o
 * @returns {Promise<{ name, blob }[]>}
 */
export async function makeFaviconFiles(src, crop, { name, themeColor, appleBg, padding = 0 }) {
  const bmp = await createImageBitmap(src);
  try {
    const png = async (size, fill = 'transparent') => canvasToBlob(await renderCanvas(bmp, { crop, width: size, height: size, fit: 'contain', padding, fill }), 'image/png');
    const files = [];
    const icoImgs = [];
    for (const s of ICO_SIZES) icoImgs.push({ size: s, bytes: await bytesOf(await png(s)) });
    files.push({ name: 'favicon.ico', blob: new Blob([buildIco(icoImgs)], { type: 'image/x-icon' }) });
    for (const f of FAVICON_PNGS) files.push({ name: f.file, blob: await png(f.size, f.bg ? safeColor(appleBg) : 'transparent') });
    files.push({ name: 'site.webmanifest', blob: new Blob([webManifest({ name, themeColor, bgColor: appleBg })], { type: 'application/manifest+json' }) });
    files.push({ name: 'favicon-snippet.html', blob: new Blob([faviconSnippet({ themeColor })], { type: 'text/html' }) });
    return files;
  } finally { bmp.close?.(); }
}

/** 작은 크기 미리보기용 PNG(16·32·48) */
export async function faviconPreviews(src, crop, padding = 0) {
  const bmp = await createImageBitmap(src);
  try {
    const out = [];
    for (const s of ICO_SIZES) out.push({ size: s, blob: await canvasToBlob(await renderCanvas(bmp, { crop, width: s, height: s, fit: 'contain', padding }), 'image/png') });
    return out;
  } finally { bmp.close?.(); }
}
