// ICO와 파비콘 세트 (PRD F9). ICO는 PNG를 그대로 담는 형식으로 직접 만듭니다(Windows Vista 이후·모든 최신 브라우저 지원).

export const ICO_SIZES = Object.freeze([16, 32, 48]);

/** 파비콘 세트 파일 목록. bg: 투명 영역을 채울지(apple-touch-icon) */
export const FAVICON_PNGS = Object.freeze([
  { file: 'favicon-16x16.png', size: 16 },
  { file: 'favicon-32x32.png', size: 32 },
  { file: 'apple-touch-icon.png', size: 180, bg: true },
  { file: 'android-chrome-192x192.png', size: 192 },
  { file: 'android-chrome-512x512.png', size: 512 },
]);

/**
 * PNG 여러 장을 ICO 하나로 묶습니다.
 * @param {{ size: number, bytes: Uint8Array }[]} images 정사각형 PNG(1~256px)
 */
export function buildIco(images) {
  if (!images.length) throw new Error('ICO에 넣을 이미지가 없습니다.');
  const head = 6 + 16 * images.length;
  const total = head + images.reduce((n, im) => n + im.bytes.length, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0, true); // 예약
  v.setUint16(2, 1, true); // 1 = 아이콘
  v.setUint16(4, images.length, true);
  let offset = head;
  images.forEach((im, i) => {
    const s = Math.round(im.size);
    if (!(s >= 1 && s <= 256)) throw new Error(`ICO 크기는 1~256px입니다(${s}).`);
    const e = 6 + 16 * i;
    v.setUint8(e, s === 256 ? 0 : s); // 너비(256은 0)
    v.setUint8(e + 1, s === 256 ? 0 : s); // 높이
    v.setUint8(e + 2, 0); // 팔레트 색 수
    v.setUint8(e + 3, 0); // 예약
    v.setUint16(e + 4, 1, true); // 색 평면
    v.setUint16(e + 6, 32, true); // 픽셀당 비트
    v.setUint32(e + 8, im.bytes.length, true);
    v.setUint32(e + 12, offset, true);
    out.set(im.bytes, offset);
    offset += im.bytes.length;
  });
  return out;
}

const HEX = /^#[0-9a-f]{6}$/i;
export const safeColor = (c, fallback = '#ffffff') => (HEX.test(String(c || '')) ? String(c).toLowerCase() : fallback);

export function webManifest({ name, themeColor, bgColor }) {
  const n = String(name || '').trim() || 'My App';
  return `${JSON.stringify({
    name: n,
    short_name: n.slice(0, 12),
    icons: [
      { src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' },
      { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    theme_color: safeColor(themeColor),
    background_color: safeColor(bgColor),
    display: 'standalone',
  }, null, 2)}\n`;
}

const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function faviconSnippet({ themeColor }) {
  return [
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">',
    '<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">',
    '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/site.webmanifest">',
    `<meta name="theme-color" content="${escAttr(safeColor(themeColor))}">`,
    '',
  ].join('\n');
}
