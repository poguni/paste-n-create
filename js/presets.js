// 기본 스타일 프리셋 22종 (PRD 6장). 템플릿은 영어, 화면에는 한국어 이름·요약을 보여 줍니다.
// swatch: 견본 색 두 개(A는 그라데이션, B는 앞 색, C는 뒤 색 점). 사용자가 고친 목록은 settings.presets에 저장합니다(PRD F5).

const WHITE_BG = 'plain solid white background';

export const DEFAULT_PRESETS = Object.freeze([
  { id: 'app-icon', name: '앱 아이콘', summary: '흰 단색 배경 · 글자 없음', aspect: '1:1', removeBg: 'optional', swatch: ['#6FB1FF', '#2E6FD8'],
    template: `App icon of {subject}. Simple bold shape centered inside a rounded square, vivid colors, clean soft shading, no text, no letters, ${WHITE_BG}.` },
  { id: 'splash', name: '스플래시 화면', summary: '세로 화면 · 넉넉한 여백', aspect: '9:16', removeBg: 'no', swatch: ['#FFD9A8', '#F08A5D'],
    template: 'Vertical mobile splash screen featuring {subject} centered, generous empty space around it, soft smooth gradient background, calm and friendly mood, no text.' },
  { id: 'character', name: '캐릭터', summary: '전신 · 흰 단색 배경', aspect: '1:1', removeBg: 'yes', swatch: ['#FFE08A', '#F5A623'],
    template: `Mascot character design of {subject}, full body, front or three-quarter view, friendly expression, clean outlines, ${WHITE_BG}.` },
  { id: 'expressions', name: '캐릭터 표정 세트', summary: '같은 화풍 · 표정 여러 개', aspect: '1:1', removeBg: 'yes', swatch: ['#FFC6D9', '#E86A92'],
    template: `Expression sheet of the same character {subject}: happy, sad, surprised, angry, sleepy. Identical art style and proportions, evenly spaced, ${WHITE_BG}.` },
  { id: 'botanical', name: '세밀화(도감)', summary: '정밀 세밀화 · 흰 배경', aspect: '3:4', removeBg: 'optional', swatch: ['#D9E8C4', '#6E9B4E'],
    template: `Detailed scientific illustration of {subject}, field guide style, anatomically accurate, fine linework with soft watercolor texture, ${WHITE_BG}.` },
  { id: 'photo', name: '사진(실사)', summary: '자연광 · 얕은 심도', aspect: '4:3', removeBg: 'no', swatch: ['#B9C6D2', '#4F6272'],
    template: 'Photorealistic photo of {subject}, natural daylight, shallow depth of field, realistic textures, high detail.' },
  { id: 'product', name: '제품·사물 사진', summary: '스튜디오 조명 · 깔끔한 배경', aspect: '1:1', removeBg: 'yes', swatch: ['#D8C8B8', '#8A6E5A'],
    template: 'Studio product photo of {subject}, soft studio lighting, clean seamless light background, subtle soft shadow, sharp focus.' },
  { id: 'flat', name: '플랫 일러스트', summary: '평면 벡터 · 제한된 색', aspect: '4:3', removeBg: 'no', swatch: ['#BFE3D0', '#3FA58A'],
    template: 'Flat vector illustration of {subject}, simple geometric shapes, limited color palette, no gradients, clean composition, no text.' },
  { id: 'watercolor', name: '수채화 일러스트', summary: '번지는 수채 · 부드러운 색', aspect: '4:3', removeBg: 'no', swatch: ['#CFE0F5', '#6E95C9'],
    template: 'Watercolor illustration of {subject}, soft bleeding pigments, gentle pastel colors, visible paper texture, no text.' },
  { id: 'storybook', name: '동화책 삽화', summary: '따뜻한 색감 · 아이 눈높이', aspect: '4:3', removeBg: 'no', swatch: ['#FFE7C2', '#D98E5A'],
    template: 'Children\'s storybook illustration of {subject}, warm colors, child eye-level view, cozy scene that tells a story, no text.' },
  { id: 'comic', name: '만화·웹툰 컷', summary: '굵은 선 · 셀 채색', aspect: '3:4', removeBg: 'no', swatch: ['#FFD0C2', '#E0604A'],
    template: 'Comic panel of {subject}, bold ink outlines, cel shading, dynamic composition, no speech bubbles, no text.' },
  { id: 'sprite', name: '게임 스프라이트', summary: '2D 실루엣 · 흰 단색 배경', aspect: '1:1', removeBg: 'yes', swatch: ['#C9F0B8', '#4CA64C'],
    template: `2D game sprite of {subject}, clear simple silhouette, bright readable colors, centered, ${WHITE_BG}.` },
  { id: 'pixel', name: '픽셀 아트', summary: '16비트 · 제한된 팔레트', aspect: '1:1', removeBg: 'yes', swatch: ['#B7A6FF', '#7C5CFF'],
    template: `16-bit pixel art of {subject}, limited color palette, crisp visible pixels, no anti-aliasing, ${WHITE_BG}.` },
  { id: 'clay', name: '3D 클레이·아이콘', summary: '점토 질감 · 은은한 조명', aspect: '1:1', removeBg: 'yes', swatch: ['#F7C7B5', '#C87F6A'],
    template: `Soft 3D clay render of {subject}, smooth plasticine texture, gentle studio lighting, rounded forms, ${WHITE_BG}.` },
  { id: 'isometric', name: '아이소메트릭', summary: '아이소메트릭 시점 장면', aspect: '1:1', removeBg: 'yes', swatch: ['#C8D8FF', '#5A78D0'],
    template: `Isometric illustration of {subject}, small diorama scene, clean edges, soft colors, ${WHITE_BG}.` },
  { id: 'ui-icons', name: 'UI 아이콘 세트', summary: '같은 굵기 선 · 단색', aspect: '1:1', removeBg: 'yes', swatch: ['#9AA0AC', '#111318'],
    template: `Line icon of {subject}, consistent stroke weight, single color, minimal and consistent style, centered, ${WHITE_BG}.` },
  { id: 'badge', name: '버튼·배지', summary: '보상 배지 · 둥근 형태', aspect: '1:1', removeBg: 'yes', swatch: ['#FFE38A', '#E0A800'],
    template: `Reward badge for a learning game app depicting {subject}, round shape, shiny highlights, playful colors, no text, ${WHITE_BG}.` },
  { id: 'sticker', name: '스티커·이모지', summary: '굵은 흰 테두리 · 귀여운 표정', aspect: '1:1', removeBg: 'yes', swatch: ['#FFF0A0', '#7ED6C6'],
    template: `Cute sticker of {subject}, thick white border, simple shapes, adorable expression, ${WHITE_BG}.` },
  { id: 'background', name: '배경·풍경', summary: '앱 배경 · 가운데는 단순하게', aspect: '16:9', removeBg: 'no', swatch: ['#BEE3F8', '#5AA0C8'],
    template: 'Landscape background of {subject} for an app screen, calm and simple center area, details toward the edges, no text, no characters in the center.' },
  { id: 'learning-card', name: '학습 카드', summary: '대상이 크게 한가운데', aspect: '3:4', removeBg: 'optional', swatch: ['#CDEBFF', '#3FA7D6'],
    template: `Educational flashcard illustration of {subject}, subject large and centered, clear and easy to explain, friendly style, no text, ${WHITE_BG}.` },
  { id: 'coloring', name: '컬러링 도안(선화)', summary: '검은 선만 · 큰 면', aspect: '3:4', removeBg: 'no', swatch: ['#FFFFFF', '#BDBDBD'],
    template: 'Coloring book page of {subject}, black outlines only, no color, no shading, uniform line weight, large open areas to color, white background.' },
  { id: 'logo', name: '로고 심볼', summary: '단순한 심볼 · 글자 없음', aspect: '1:1', removeBg: 'yes', swatch: ['#C9CDD5', '#5B616E'],
    template: `Simple logo symbol representing {subject}, minimal geometric mark, flat single or two colors, no text, no letters, ${WHITE_BG}.` },
]);

export const REMOVE_BG_LABEL = { yes: '배경 제거', optional: '배경 제거 선택', no: '' };

/** 프리셋 템플릿에 입력값을 넣어 최종 프롬프트를 만듭니다. */
export function composePrompt(preset, subject) {
  const s = String(subject ?? '').trim();
  if (!s) return '';
  if (!preset?.template) return s;
  return preset.template.includes('{subject}') ? preset.template.replaceAll('{subject}', s) : `${preset.template} ${s}`;
}

const ASPECT_SET = new Set(['1:1', '3:4', '4:3', '9:16', '16:9']);
const REMOVE_BG = new Set(['yes', 'optional', 'no']);
const COLOR = /^#[0-9a-f]{6}$/i;
export const USER_SWATCH = Object.freeze(['#D5D8DE', '#8A909C']);

export function findPreset(id, list = DEFAULT_PRESETS) {
  return list.find((p) => p.id === id) || list[0] || DEFAULT_PRESETS[0];
}

/** 저장된 프리셋 하나를 바로잡습니다. 맞지 않으면 null */
export function normalizePreset(p) {
  if (!p || typeof p !== 'object') return null;
  const id = String(p.id || '').trim();
  const name = String(p.name || '').trim();
  const template = String(p.template || '').trim();
  if (!id || !name || !template) return null;
  const sw = Array.isArray(p.swatch) && p.swatch.length === 2 && p.swatch.every((c) => COLOR.test(c)) ? [...p.swatch] : [...USER_SWATCH];
  return {
    id: id.slice(0, 60),
    name: name.slice(0, 40),
    summary: String(p.summary || '').trim().slice(0, 80),
    aspect: ASPECT_SET.has(p.aspect) ? p.aspect : '1:1',
    removeBg: REMOVE_BG.has(p.removeBg) ? p.removeBg : 'no',
    swatch: sw,
    template: template.slice(0, 2000),
  };
}

/** 저장된 목록을 바로잡습니다. 비었거나 맞지 않으면 null(기본 22종 사용) */
export function normalizePresetList(list) {
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const p = normalizePreset(raw);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out.length ? out : null;
}

/** 겹치지 않는 새 프리셋 ID */
export function newPresetId(list) {
  const ids = new Set(list.map((p) => p.id));
  for (let i = 1; ; i++) if (!ids.has(`user-${i}`)) return `user-${i}`;
}
