import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderName, uniqueName, cleanPart, promptsCsv, dateToken } from '../js/naming.js';
import { makeZip, crc32 } from '../js/zip.js';
import { buildIco, webManifest, faviconSnippet, safeColor } from '../js/favicon.js';
import { cropRect, outSize, drawLayout, normalizeRecipe, isIdentity } from '../js/imageops.js';

const V = { project: 'eco', preset: 'botanical', name: 'dragonfly', index: 1, engine: 'FLUX.1 schnell', w: 512, h: 512, date: '20261128' };

test('이름 규칙: PRD 예시와 토큰', () => {
  assert.equal(renderName('{project}_{name}_{index}', V), 'eco_dragonfly_001');
  assert.equal(renderName('{name}-{w}x{h}', V), 'dragonfly-512x512');
  assert.equal(renderName('{engine}_{date}', V), 'flux.1_schnell_20261128');
  assert.equal(renderName('{preset}_{index}', { ...V, index: 7 }, { digits: 2 }), 'botanical_07');
  assert.equal(renderName('{index}', { ...V, index: 12 }, { digits: 1 }), '12');
});

test('이름 규칙: 영문 소문자 바꾸기와 한글 그대로 두기', () => {
  const k = { ...V, project: '생태 앱', name: '푸른 잠자리' };
  assert.equal(renderName('{project}_{name}_{index}', k, { slug: true }), '001');
  assert.equal(renderName('{project}_{name}_{index}', k, { slug: false }), '생태_앱_푸른_잠자리_001');
  assert.equal(renderName('My Project_{name}', V, { slug: true }), 'my_project_dragonfly');
  assert.equal(cleanPart('a/b:c*?"<>|d', false), 'a_b_c_d');
  assert.equal(cleanPart('  Hello World!! ', true), 'hello_world');
});

test('이름 규칙: 빈 토큰은 구분자를 남기지 않고, 모두 비면 image', () => {
  assert.equal(renderName('{project}_{name}_{index}', { ...V, project: '' }), 'dragonfly_001');
  assert.equal(renderName('{name}_{w}x{h}', { ...V, w: 0, h: 0 }), 'dragonfly');
  assert.equal(renderName('{name}', { name: '' }), 'image');
  assert.equal(renderName('{name}', { name: '잠자리' }, { slug: true }), 'image');
  assert.match(renderName('{date}', {}), /^\d{8}$/);
  assert.equal(dateToken(new Date(2026, 0, 5)), '20260105');
});

test('같은 이름은 _2, _3을 붙이고 대소문자는 같게 봅니다', () => {
  const taken = new Set();
  assert.equal(uniqueName('eco_001', 'png', taken), 'eco_001.png');
  assert.equal(uniqueName('eco_001', 'png', taken), 'eco_001_2.png');
  assert.equal(uniqueName('ECO_001', 'png', taken), 'ECO_001_3.png');
  assert.equal(uniqueName('eco_001', 'webp', taken), 'eco_001.webp');
  const t2 = new Set(['prompts.csv']);
  assert.equal(uniqueName('prompts', 'csv', t2), 'prompts_2.csv');
});

test('prompts.csv: BOM, 따옴표·줄바꿈 처리', () => {
  const csv = promptsCsv([{ file: 'a.png', name: 'a', prompt: '쉼표, "따옴표"', final_prompt: 'x\ny', preset: 'p', engine: 'e', model: 'm', cost_usd: 0.01, width: 1, height: 2 }]);
  assert.ok(csv.startsWith('﻿file,name,prompt,final_prompt,preset,engine,model,cost_usd,width,height\r\n'));
  assert.ok(csv.includes('a.png,a,"쉼표, ""따옴표""","x\ny",p,e,m,0.01,1,2'));
});

test('ZIP: CRC32와 구조(저장 방식, UTF-8 이름)', () => {
  assert.equal(crc32(new TextEncoder().encode('hello')), 0x3610a686);
  assert.equal(crc32(new Uint8Array()), 0);
  const zip = makeZip([{ name: '잠자리.txt', data: 'hello' }, { name: 'b.bin', data: new Uint8Array([1, 2, 3]) }], new Date(2026, 10, 28, 12, 30, 10));
  const v = new DataView(zip.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint16(6, true), 0x0800);
  assert.equal(v.getUint32(14, true), 0x3610a686);
  const nameLen = v.getUint16(26, true);
  assert.equal(new TextDecoder().decode(zip.slice(30, 30 + nameLen)), '잠자리.txt');
  // 끝 레코드
  const end = zip.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50);
  assert.equal(v.getUint16(end + 10, true), 2);
  const cenOff = v.getUint32(end + 16, true);
  assert.equal(v.getUint32(cenOff, true), 0x02014b50);
  // 두 번째 파일의 로컬 헤더 위치가 중앙 디렉터리와 맞음
  const cen2 = cenOff + 46 + v.getUint16(cenOff + 28, true);
  const off2 = v.getUint32(cen2 + 42, true);
  assert.equal(v.getUint32(off2, true), 0x04034b50);
  assert.deepEqual([...zip.slice(off2 + 30 + 5, off2 + 30 + 5 + 3)], [1, 2, 3]);
});

test('ICO: 헤더·디렉터리·PNG 데이터 위치', () => {
  const a = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
  const b = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2, 3]);
  const ico = buildIco([{ size: 16, bytes: a }, { size: 256, bytes: b }]);
  const v = new DataView(ico.buffer);
  assert.equal(v.getUint16(0, true), 0);
  assert.equal(v.getUint16(2, true), 1);
  assert.equal(v.getUint16(4, true), 2);
  assert.equal(ico[6], 16); assert.equal(ico[7], 16);
  assert.equal(ico[22], 0); assert.equal(ico[23], 0); // 256은 0으로 적음
  assert.equal(v.getUint16(6 + 4, true), 1);
  assert.equal(v.getUint16(6 + 6, true), 32);
  assert.equal(v.getUint32(6 + 8, true), 5);
  assert.equal(v.getUint32(6 + 12, true), 6 + 32);
  assert.equal(v.getUint32(22 + 12, true), 6 + 32 + 5);
  assert.deepEqual([...ico.slice(38, 43)], [...a]);
  assert.equal(ico.length, 38 + 5 + 6);
  assert.throws(() => buildIco([]));
  assert.throws(() => buildIco([{ size: 300, bytes: a }]));
});

test('파비콘: manifest와 HTML 코드', () => {
  const m = JSON.parse(webManifest({ name: '생태 도감', themeColor: '#2F5BFF', bgColor: 'red' }));
  assert.equal(m.name, '생태 도감');
  assert.equal(m.theme_color, '#2f5bff');
  assert.equal(m.background_color, '#ffffff');
  assert.equal(m.icons.length, 2);
  const s = faviconSnippet({ themeColor: '"><script>' });
  assert.ok(s.includes('href="/favicon.ico"'));
  assert.ok(s.includes('content="#ffffff"'));
  assert.equal(safeColor('#ABCDEF'), '#abcdef');
});

test('자르기 영역: 비율 고정, 가운데, 크기·위치 제한', () => {
  assert.deepEqual(cropRect(1000, 500, null), { x: 0, y: 0, w: 1000, h: 500 });
  assert.deepEqual(cropRect(1000, 500, { ratio: '1:1', cx: 0.5, cy: 0.5, scale: 1 }), { x: 250, y: 0, w: 500, h: 500 });
  assert.deepEqual(cropRect(1000, 500, { ratio: '1:1', cx: 0, cy: 0.5, scale: 1 }), { x: 0, y: 0, w: 500, h: 500 });
  assert.deepEqual(cropRect(1000, 1000, { ratio: '9:16', cx: 0.5, cy: 0.5, scale: 1 }), { x: 219, y: 0, w: 563, h: 1000 });
  assert.deepEqual(cropRect(1000, 1000, { ratio: '16:9', cx: 1, cy: 1, scale: 0.5 }), { x: 500, y: 719, w: 500, h: 281 });
});

test('결과 크기와 맞춤 방식', () => {
  assert.deepEqual(outSize(1000, 500, {}), { w: 1000, h: 500 });
  assert.deepEqual(outSize(1000, 500, { width: 200 }), { w: 200, h: 100 });
  assert.deepEqual(outSize(1000, 500, { height: 100 }), { w: 200, h: 100 });
  assert.deepEqual(outSize(100, 100, { width: 20000, height: 20000 }), { w: 8192, h: 8192 });
  // contain: 가로로 긴 그림을 정사각형에 넣으면 위아래 여백
  assert.deepEqual(drawLayout(200, 100, 100, 100, 'contain'), { sx: 0, sy: 0, sw: 200, sh: 100, dx: 0, dy: 25, dw: 100, dh: 50 });
  // cover: 가운데를 잘라 채움
  assert.deepEqual(drawLayout(200, 100, 100, 100, 'cover'), { sx: 50, sy: 0, sw: 100, sh: 100, dx: 0, dy: 0, dw: 100, dh: 100 });
  assert.deepEqual(drawLayout(200, 100, 100, 100, 'stretch'), { sx: 0, sy: 0, sw: 200, sh: 100, dx: 0, dy: 0, dw: 100, dh: 100 });
  // 여백 10%: 안쪽 80×80
  assert.deepEqual(drawLayout(100, 100, 100, 100, 'contain', 10), { sx: 0, sy: 0, sw: 100, sh: 100, dx: 10, dy: 10, dw: 80, dh: 80 });
});

test('후처리 설정 정리와 원본 그대로 판단', () => {
  const r = normalizeRecipe({ width: -5, height: 99999, fit: 'x', fill: 'blue', padding: 90, format: 'gif', quality: 5 });
  assert.deepEqual(r, { width: 0, height: 8192, fit: 'contain', fill: 'transparent', padding: 40, format: 'original', quality: 1, jpegBg: '#ffffff' });
  assert.equal(isIdentity(normalizeRecipe({}), null), true);
  assert.equal(isIdentity(normalizeRecipe({ format: 'webp' }), null), false);
  assert.equal(isIdentity(normalizeRecipe({}), { ratio: '1:1' }), false);
});

import { normalizeSettings } from '../js/settings.js';

test('설정: 후처리·내보내기 값 정리', () => {
  const s = normalizeSettings({ bgQuality: 'ultra', output: { format: 'webp', padding: 99 }, export: { rule: '   ', digits: 9, target: 'x', slug: false }, favicon: { themeColor: 'red', name: '앱' } });
  assert.equal(s.bgQuality, 'normal');
  assert.equal(s.output.format, 'webp');
  assert.equal(s.output.padding, 40);
  assert.equal(s.export.rule, '{project}_{name}_{index}');
  assert.equal(s.export.digits, 6);
  assert.equal(s.export.target, 'current');
  assert.equal(s.export.slug, false);
  assert.equal(s.favicon.themeColor, '#ffffff');
  assert.equal(s.favicon.name, '앱');
  const d = normalizeSettings(null);
  assert.equal(d.export.project, 'my-app');
  assert.equal(d.output.format, 'original');
});

import { extOf } from '../js/imageops.js';

test('검토 반영: 자르기 영역이 그림 밖으로 나가지 않음', () => {
  for (const [W, H] of [[1000, 667], [1023, 769], [333, 1001]]) {
    for (const ratio of ['16:9', '9:16', '3:4', '4:3', '1:1']) {
      for (const cx of [0, 0.37, 1]) {
        const c = cropRect(W, H, { ratio, cx, cy: 1 - cx, scale: 0.83 });
        assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= W && c.y + c.h <= H, `${W}x${H} ${ratio} ${cx}`);
      }
    }
  }
});

test('검토 반영: CSV 수식 막기와 확장자', () => {
  const csv = promptsCsv([{ file: 'a.png', prompt: '=HYPERLINK("x")', name: '-1+2', preset: '@p', cost_usd: -0 }]);
  assert.ok(csv.includes(`a.png,'-1+2,"'=HYPERLINK(""x"")",,'@p,,,0,,`));
  assert.equal(extOf('image/jpeg'), 'jpg');
  assert.equal(extOf('image/webp'), 'webp');
  assert.equal(extOf('application/octet-stream'), 'png');
  assert.equal(extOf('image/svg+xml'), 'png');
});

test('후처리 탭 낱장 저장 이름: PastenCreate_날짜_2자리 번호(대소문자 유지)', () => {
  const rule = 'PastenCreate_{date}_{index}';
  assert.equal(renderName(rule, { date: '20261129', index: 3 }, { slug: false, digits: 2 }), 'PastenCreate_20261129_03');
  assert.equal(renderName(rule, { date: '20261129', index: 125 }, { slug: false, digits: 2 }), 'PastenCreate_20261129_125');
});
