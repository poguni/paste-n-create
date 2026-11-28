// 후처리 (PRD F8): 자르기 → 크기·맞춤 → 여백 → 형식 변환. 모두 브라우저 Canvas로 처리하고 외부로 보내지 않습니다.
// 위치·크기 계산은 순수 함수라 node --test로 확인합니다(tests/export.test.js).

import { buildIco, ICO_SIZES } from './favicon.js';

export const CROP_RATIOS = Object.freeze(['1:1', '3:4', '4:3', '9:16', '16:9']);
export const SIZE_PRESETS = Object.freeze([
  [0, 0, '원본 크기'], [64, 64, '64×64'], [128, 128, '128×128'], [256, 256, '256×256'], [512, 512, '512×512'],
  [1024, 1024, '1024×1024'], [1080, 1920, '1080×1920 (세로)'], [1920, 1080, '1920×1080 (가로)'],
]);
export const FORMATS = Object.freeze({
  original: { label: '원본', ext: null, mime: null },
  png: { label: 'PNG', ext: 'png', mime: 'image/png' },
  webp: { label: 'WebP', ext: 'webp', mime: 'image/webp' },
  jpeg: { label: 'JPEG', ext: 'jpg', mime: 'image/jpeg' },
  ico: { label: 'ICO', ext: 'ico', mime: 'image/x-icon' },
});
export const MAX_SIDE = 8192;

export function defaultRecipe() {
  return { width: 0, height: 0, fit: 'contain', fill: 'transparent', padding: 0, format: 'original', quality: 0.9, jpegBg: '#ffffff' };
}

const HEX = /^#[0-9a-f]{6}$/i;
const clamp = (v, a, b, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : d; };

export function normalizeRecipe(r) {
  const d = defaultRecipe();
  const o = r && typeof r === 'object' ? r : {};
  return {
    width: Math.round(clamp(o.width, 0, MAX_SIDE, 0)),
    height: Math.round(clamp(o.height, 0, MAX_SIDE, 0)),
    fit: ['cover', 'contain', 'stretch'].includes(o.fit) ? o.fit : d.fit,
    fill: o.fill === 'transparent' || HEX.test(String(o.fill)) ? o.fill : d.fill,
    padding: Math.round(clamp(o.padding, 0, 40, 0)),
    format: FORMATS[o.format] ? o.format : d.format,
    quality: clamp(o.quality, 0.3, 1, d.quality),
    jpegBg: HEX.test(String(o.jpegBg)) ? o.jpegBg : d.jpegBg,
  };
}

export const ratioOf = (a) => { const [x, y] = String(a).split(':').map(Number); return x > 0 && y > 0 ? x / y : NaN; };

/**
 * 비율을 고정한 자르기 영역. crop: { ratio, cx, cy, scale } (cx·cy는 0~1 중심, scale은 가능한 최대 영역 대비 0.2~1)
 * 없거나 비율이 맞지 않으면 전체 영역
 */
export function cropRect(W, H, crop) {
  const r = ratioOf(crop?.ratio);
  if (!crop || !Number.isFinite(r)) return { x: 0, y: 0, w: W, h: H };
  let w = W / H > r ? H * r : W;
  let h = w / r;
  const s = clamp(crop.scale, 0.2, 1, 1);
  w *= s; h *= s;
  const cx = clamp(crop.cx, 0, 1, 0.5) * W;
  const cy = clamp(crop.cy, 0, 1, 0.5) * H;
  // 너비·높이를 먼저 정수로 정한 뒤 위치를 맞춰 영역이 그림 밖으로 1px도 나가지 않게 합니다.
  const iw = Math.max(1, Math.min(W, Math.round(w)));
  const ih = Math.max(1, Math.min(H, Math.round(h)));
  const x = Math.min(W - iw, Math.max(0, Math.round(cx - iw / 2)));
  const y = Math.min(H - ih, Math.max(0, Math.round(cy - ih / 2)));
  return { x, y, w: iw, h: ih };
}

/** 결과 크기. 너비·높이 중 하나만 정하면 비율을 지킵니다. */
export function outSize(sw, sh, { width = 0, height = 0 } = {}) {
  let w = width;
  let h = height;
  if (w && !h) h = Math.round((w * sh) / sw);
  else if (h && !w) w = Math.round((h * sw) / sh);
  else if (!w && !h) { w = sw; h = sh; }
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * 원본(sw×sh)을 결과(ow×oh)에 그릴 위치. padding은 가장자리 여백(%).
 * cover: 잘라서 채우기, contain: 여백 넣어 맞추기, stretch: 늘리기
 * @returns {{ sx, sy, sw, sh, dx, dy, dw, dh }}
 */
export function drawLayout(sw, sh, ow, oh, fit = 'contain', padding = 0) {
  const p = clamp(padding, 0, 40, 0) / 100;
  const bx = ow * p;
  const by = oh * p;
  const iw = ow - 2 * bx;
  const ih = oh - 2 * by;
  if (fit === 'stretch') return { sx: 0, sy: 0, sw, sh, dx: bx, dy: by, dw: iw, dh: ih };
  if (fit === 'cover') {
    const k = Math.max(iw / sw, ih / sh);
    const cw = iw / k;
    const ch = ih / k;
    return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch, dx: bx, dy: by, dw: iw, dh: ih };
  }
  const k = Math.min(iw / sw, ih / sh);
  const dw = sw * k;
  const dh = sh * k;
  return { sx: 0, sy: 0, sw, sh, dx: bx + (iw - dw) / 2, dy: by + (ih - dh) / 2, dw, dh };
}

/** 원본을 그대로 내보내도 되는지(자르기·크기·여백·형식 변환이 없음) */
export function isIdentity(recipe, crop) {
  return recipe.format === 'original' && !recipe.width && !recipe.height && !recipe.padding && !crop;
}

const WEB_MIMES = ['image/png', 'image/webp', 'image/jpeg'];
/** 파일 확장자. PNG·WebP·JPEG가 아니면 png */
export const extOf = (mime) => (mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png');

// ───────── 브라우저 전용 ─────────

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

export function canvasToBlob(c, type, quality) {
  if (c.convertToBlob) return c.convertToBlob({ type, quality });
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('이미지를 만들지 못했습니다.'))), type, quality));
}

/** 많이 줄일 때는 반씩 나눠 줄여 작은 크기(16px 등)도 뭉개지지 않게 합니다. */
function drawScaled(ctx, src, s, d) {
  let cur = src;
  let { sx, sy, sw, sh } = s;
  while (sw / 2 > d.dw && sh / 2 > d.dh) {
    const w = Math.max(1, Math.round(sw / 2));
    const h = Math.max(1, Math.round(sh / 2));
    const tmp = makeCanvas(w, h);
    const t = tmp.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(cur, sx, sy, sw, sh, 0, 0, w, h);
    cur = tmp; sx = 0; sy = 0; sw = w; sh = h;
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, sx, sy, sw, sh, d.dx, d.dy, d.dw, d.dh);
}

/** 그림을 캔버스에 그립니다. fill: 'transparent' 또는 색 */
export async function renderCanvas(source, { crop = null, width = 0, height = 0, fit = 'contain', padding = 0, fill = 'transparent' } = {}) {
  const bmp = source instanceof Blob ? await createImageBitmap(source) : source;
  try {
    const c = cropRect(bmp.width, bmp.height, crop);
    const o = outSize(c.w, c.h, { width, height });
    const L = drawLayout(c.w, c.h, o.w, o.h, fit, padding);
    const canvas = makeCanvas(o.w, o.h);
    const ctx = canvas.getContext('2d');
    if (fill && fill !== 'transparent') { ctx.fillStyle = fill; ctx.fillRect(0, 0, o.w, o.h); }
    drawScaled(ctx, bmp, { sx: c.x + L.sx, sy: c.y + L.sy, sw: L.sw, sh: L.sh }, L);
    return canvas;
  } finally {
    if (source instanceof Blob) bmp.close?.();
  }
}


/**
 * 내보낼 파일 하나를 만듭니다.
 * @param {Blob} src 원본 또는 배경 제거본
 * @param {object} recipe normalizeRecipe 결과
 * @param {object|null} crop 결과마다 정한 자르기
 * @returns {Promise<{ blob: Blob, ext: string, width: number, height: number }>}
 */
export async function exportImage(src, recipe, crop = null) {
  if (isIdentity(recipe, crop) && WEB_MIMES.includes(src.type)) {
    const b = await createImageBitmap(src);
    const out = { blob: src, ext: extOf(src.type), width: b.width, height: b.height };
    b.close?.();
    return out;
  }
  if (recipe.format === 'ico') {
    // 16·32·48을 기본으로 담고, 256 이하로 크기를 정했으면 그 크기도 넣습니다.
    const sizes = [...ICO_SIZES];
    const want = Math.max(recipe.width, recipe.height);
    if (want > 48 && want <= 256) sizes.push(want);
    const bmp = await createImageBitmap(src);
    try {
      const images = [];
      for (const s of sizes) {
        const c = await renderCanvas(bmp, { crop, width: s, height: s, fit: recipe.fit, padding: recipe.padding, fill: recipe.fill });
        images.push({ size: s, bytes: new Uint8Array(await (await canvasToBlob(c, 'image/png')).arrayBuffer()) });
      }
      const max = Math.max(...sizes);
      return { blob: new Blob([buildIco(images)], { type: 'image/x-icon' }), ext: 'ico', width: max, height: max };
    } finally { bmp.close?.(); }
  }
  const mime = recipe.format === 'original' ? (WEB_MIMES.includes(src.type) ? src.type : 'image/png') : FORMATS[recipe.format].mime;
  const fill = mime === 'image/jpeg' ? (recipe.fill === 'transparent' ? recipe.jpegBg : recipe.fill) : recipe.fill;
  const c = await renderCanvas(src, { crop, width: recipe.width, height: recipe.height, fit: recipe.fit, padding: recipe.padding, fill });
  const blob = await canvasToBlob(c, mime, mime === 'image/png' ? undefined : recipe.quality);
  return { blob, ext: extOf(blob.type || mime), width: c.width, height: c.height };
}
