// 테마 전환과 테마별 문구 (PRD F13, DESIGN.md 4.1)
// 버튼·탭 이름은 세 테마가 같고, 영역 제목과 상태 문구만 테마별로 다릅니다(docs/implementation-plan.md 1장).

import { THEMES, DEFAULT_THEME } from './settings.js';

const STORAGE_KEY = 'pnc.theme';

export const THEME_INFO = Object.freeze({
  gallery: { name: '갤러리형', desc: '어두운 전시장. 그림이 가장 돋보입니다.' },
  cute: { name: '귀엽고 밝은', desc: '크림색 바탕의 파스텔 스티커와 알약 버튼.' },
  clean: { name: '세련되고 깔끔한', desc: '흰 스튜디오, 가는 선, 숫자 중심 정보.' },
});

const COPY = {
  gallery: { presetsTitle: '스타일 프리셋', results: (n) => `결과 ${n}장`, inspector: '선택한 이미지', running: '생성 중', queued: '대기 중' },
  cute: { presetsTitle: '어떤 그림을 그릴까요?', results: (n) => `짠! 결과 ${n}장`, inspector: '꾸미고 저장하기', running: '그리는 중이에요', queued: '차례를 기다려요' },
  clean: { presetsTitle: '프리셋', results: (n) => `결과 ${n}장`, inspector: '선택한 이미지', running: '생성 중', queued: '대기' },
};

export function loadTheme() {
  try {
    const t = localStorage.getItem(STORAGE_KEY);
    return THEMES.includes(t) ? t : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** 새로 고침 없이 바로 적용하고 저장합니다(테마는 민감 정보가 아님). */
export function applyTheme(theme) {
  const t = THEMES.includes(theme) ? theme : DEFAULT_THEME;
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(STORAGE_KEY, t); } catch { /* 저장 공간이 막혀도 화면에는 적용 */ }
  return t;
}

export function currentTheme() {
  const t = document.documentElement.dataset.theme;
  return THEMES.includes(t) ? t : DEFAULT_THEME;
}

export function copy(key, ...args) {
  const v = COPY[currentTheme()][key];
  return typeof v === 'function' ? v(...args) : v;
}

export function nextTheme(t = currentTheme()) {
  return THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
}
