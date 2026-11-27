# 이미지 작업실(Paste n Create) 구현 계획

> 기준 문서: `docs/prd-paste-n-create.md`(PRD v0.2), `design/DESIGN.md`, `design/theme-*.html`
> 작성일: 2026-11-27

## 1. 확정한 결정 사항

| 항목 | 결정 |
|---|---|
| 폴더 구조 | 지금 구조 유지. `docs/`, `design/`는 그대로 두고 앱 파일(`index.html`, `css/`, `js/`, `worker/`)을 저장소 루트에 추가. 문서 안 경로 표기는 실제 경로로 고침 |
| 테마 문구 | 버튼·탭·토글 이름은 세 테마 공통(예: "★만 보기", "생성하기 · N장"). 영역 제목과 상태 문구만 테마별로 허용(B의 "짠! 결과 N장", "꾸미고 저장하기", "그리는 중이에요" 등). 이모지 ⭐는 ★ 기호로 대체 |
| 진행 방식 | 마일스톤마다 구현 → 검증 → 사용자 확인(실제 API 키 테스트) 후 다음 단계 |
| 기본 모델 (M0) | OpenRouter: `openai/gpt-image-2`·`bytedance-seed/seedream-5-0-flash`·`black-forest-labs/flux-3-image-klein`. Gemini: `gemini-2.5-flash-image`(2027-03-15 종료 예정). Cloudflare: `flux-1-schnell`. 자세한 내용은 `docs/m0-research.md` |
| API 호출 방식 (M0) | OpenRouter는 Images API(`/api/v1/images`), Gemini는 즉시·배치 모두 `generateContent`. 둘 다 브라우저에서 바로 호출(CORS 확인됨) |
| 배포 시점 | localhost(`python -m http.server 8000`)에서 M1을 확인한 뒤 공개 저장소 생성과 GitHub Pages 배포. 배포 전 키 하드코딩 여부 재점검 |

## 2. 시안과 DESIGN.md가 다를 때의 기준

- DESIGN.md가 우선입니다. 예: C 테마 사용량 막대는 시안(유료 검정, 무료 파랑) 대신 DESIGN 6.1(유료 `--accent`, 무료 `--free`)을 따릅니다.
- 시안에 없는 화면(설정, 일괄 생성 대기열, 키 입력 대화상자, 확대 보기, 실패 카드, 카드 위 동작 버튼, 토스트, 헤더 자물쇠 "키 N/3")은 DESIGN 4~7장의 토큰과 규칙으로 세 테마용을 새로 만듭니다.
- 결과 카드는 비율이 달라도 잘리지 않게 카드 안에 맞춰(contain) 보여 줍니다.
- 시안에서 `overflow: hidden`인 프리셋 목록은 실제로는 각자 스크롤합니다.

## 3. 마일스톤

| 단계 | 내용 | 검증 |
|---|---|---|
| M0 준비 | `.gitignore`, OpenRouter·Gemini·Cloudflare 공식 문서로 최신 모델 ID·가격·호출 형식 확인, 기본 모델 3개 후보 정리 | 모델 표를 사용자에게 보여 주고 확정 |
| M1 틀·테마·키·OpenRouter | 앱 화면 틀(3단, 영역마다 스크롤), 테마 3종 즉시 전환(`pnc.theme`), 키 입력 대화상자(메모리 전용 `keys.js`), 설정(모델 관리·테마), 한 줄 모드, OpenRouter 유료 생성과 무료 모델 자동 탐지, 결과 카드와 확대 보기, 세션 결과 IndexedDB 보관 | Playwright로 세 테마를 1440×784·1440×736에서 찍어 시안과 비교. 키 입력 후 저장소에 키가 없는지, 새로 고치면 키가 사라지는지 확인. 사용자 키로 실제 생성 |
| M2 엔진 확장·비교·비용 | `worker/cf-image-proxy.js`와 연결 안내, Cloudflare·Gemini 즉시 모드 어댑터, 여러 엔진 동시 생성, 비교 격자, 사용량 막대, 예산 한도 | `node --test`로 비용·뉴런 계산, 예산 차단 테스트 |
| M3 일괄 생성·프리셋 | 목록·CSV 입력, 대기열(엔진별 동시 처리 수, 일시 정지·재개·취소, 재시도 2→4→8초), Gemini 배치(작업 ID 보관), 기본 프리셋 22종과 관리, 다른 엔진으로 다시 생성 | 가짜 어댑터로 80건 대기열, 429 재시도, 취소 테스트 |
| M4 후처리·내보내기 | 배경 제거(Web Worker), 크기·자르기·여백·형식 변환, ICO 직접 구현, 파비콘 세트, ZIP, 프로젝트 폴더 저장, 이름 규칙, `prompts.csv` | ICO 바이트 구조, 이름 규칙, 중복 이름 `_2` 단위 테스트. 브라우저에서 실제 변환 확인 |
| M5 Flow·다듬기 | Flow로 보내기, 폴더 감시, 끌어다 놓기, 붙여 넣기, 참조 이미지(F12), 키보드 조작, 오류 문구 | 세 테마 대비·초점 점검, 키보드만으로 조작 |

## 4. 검증 원칙

- 순수 로직(비용, 이름 규칙, CSV, ICO, 대기열)은 `node --test` 단위 테스트로 확인합니다.
- 화면은 Playwright 스크린샷으로 시안과 비교합니다.
- 실제 생성 호출은 사용자 키가 있어야 하므로 마일스톤마다 사용자 확인을 받습니다.
- 마일스톤마다 구현과 분리된 검토(code-reviewer/verifier)를 거친 뒤 완료로 보고합니다.
