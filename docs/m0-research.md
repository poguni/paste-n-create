# M0 조사 결과: 엔진별 최신 API·모델·가격

> 조사일: 2026-11-27. 공식 문서와 공개 API(키 없이 조회 가능한 목록·가격·CORS 사전 요청)로 확인했습니다.
> 가격과 모델 ID는 자주 바뀌므로 앱은 고정값이 아니라 **설정의 기본값**으로만 씁니다.

## 확정한 기본 모델 (2026-11-27 사용자 결정)

| 엔진 | 슬롯 | 모델 ID | 장당 예상 단가(설정 기본값) |
|---|---|---|---|
| OpenRouter | 고품질 | `openai/gpt-image-2` | $0.05 (추정, 생성 후 `usage.cost`로 교체) |
| OpenRouter | 균형 | `bytedance-seed/seedream-5-0-flash` | $0.018 |
| OpenRouter | 저가 | `black-forest-labs/flux-3-image-klein` | $0.009 (1K) |
| Gemini | 기본 | `gemini-2.5-flash-image` | 즉시 $0.039 / 배치 $0.0195 |
| Gemini | 목록에 함께 넣음(사용 안 함 상태) | `gemini-nano-banana-2.1`, `gemini-3-pro-image` | 2.1: $0.0336 / $0.0168, Pro: $0.134 |
| Cloudflare | 기본 | `@cf/black-forest-labs/flux-1-schnell` | 약 58 뉴런 |
| Cloudflare | 목록에 함께 넣음 | `@cf/black-forest-labs/flux-2-klein-4b` | 약 104 뉴런 |

- Gemini 2.5 Flash Image는 **2027-03-15 종료 예정**입니다. 그 전에 설정에서 기본 모델을 바꿔야 하며, 앱은 모델 응답의 `modelStatus`(LEGACY·RETIRED)나 종료 오류를 받으면 "모델 ID 확인" 안내를 보여 줍니다.

## 0. PRD와 달라진 점 요약

| 항목 | PRD v0.2 | 확인 결과 | 앱에 반영할 내용 |
|---|---|---|---|
| OpenRouter 호출 방식 | Chat Completions + `modalities` | 이미지 전용 **Images API**(`POST /api/v1/images`)가 나왔고, 새 이미지 모델은 이쪽으로만 제공. 이미지 전용 모델은 Chat Completions에서 실패 | Images API 하나만 사용 |
| OpenRouter 브라우저 호출 | 미확인 | CORS 허용(`Access-Control-Allow-Origin: *`), `X-Title`·`HTTP-Referer` 헤더 허용 | 브라우저에서 바로 호출 |
| Gemini 모델 | 2.5 Flash Image 기본 | **Nano Banana 2.1**(`gemini-nano-banana-2.1`)이 새 기본 권장. 2.5 Flash Image는 2027-03-15 종료 예정 | 기본 모델을 2.1로 |
| Gemini 호출 방식 | `generateContent` | Google은 새 **Interactions API**를 권장하지만, `generateContent`는 "legacy, 계속 완전 지원". **배치 API는 `generateContent`에서만 가능** | 즉시·배치 모두 `generateContent`로 통일(요청 형식 하나) |
| Gemini 브라우저 호출 | 확인 필요 | `generateContent`, `batchGenerateContent` 모두 CORS 허용, `x-goog-api-key` 헤더 허용 | Worker 중계 불필요 |
| Cloudflare flux-1-schnell 비율 | 1:1 등 5종 | 입력이 `prompt`, `steps`(최대 8)뿐. **너비·높이 지정 불가(정사각형)** | schnell은 1:1로 생성, 다른 비율은 후처리에서 자르기 안내 |
| Cloudflare FLUX.2 | 멀티파트 | 확인. `multipart: { body, contentType }` 형식. 공식 페이지에 Worker 예시 코드 없음 | M2에서 실제 계정으로 확인 후 Worker 분기 추가 |
| Cloudflare 무료 차단 모델 | FLUX 막힌 근거 없음 | 2026-07-28 차단 목록은 Kimi·GLM·DeepSeek 등 텍스트 모델뿐. FLUX는 목록에 없음 | 변경 없음 |
| OpenRouter 무료 이미지 모델 | Recraft 1개(11-28 종료 예정) | 오늘도 `recraft/recraft-v4.1-flash-v2:free` 1개만 있음 | 자동 탐지 방식 그대로. 내일 이후 "현재 없음"이 정상 |

## 1. OpenRouter (E1, E2)

### 1.1 호출 형식 (Images API)

```
POST https://openrouter.ai/api/v1/images
Authorization: Bearer <키>
Content-Type: application/json
X-Title: Paste n Create
```

```json
{
  "model": "black-forest-labs/flux-3-image-klein",
  "prompt": "...",
  "aspect_ratio": "1:1",
  "n": 1,
  "background": "transparent",
  "quality": "medium",
  "output_format": "png",
  "input_references": [{ "type": "image_url", "image_url": { "url": "data:image/png;base64,..." } }]
}
```

- 응답: `data[i].b64_json`, `data[i].media_type`, `usage.cost`(USD, 실제 비용). `response_format` 기본값이 b64.
- 모델마다 지원하는 값이 다릅니다. `GET /api/v1/images/models`의 `supported_parameters`(enum·range·boolean, 없으면 미지원)를 보고 그 모델이 받는 값만 보냅니다. 예: `background`는 GPT Image, Seedream 등만, `quality`는 OpenAI 계열만 지원합니다.
- 가격: `GET /api/v1/images/models/{id}/endpoints`의 `pricing[]` (`unit`: image·megapixel·token, `variant`: 해상도별).
- 과금: 성공하면 전액, 실패·취소(502)는 과금하지 않음.
- 주요 오류: 402(크레딧 부족 또는 일시 예산 초과, `Retry-After` 준수), 403 `openrouter_key_limit`(키 사용 한도 도달), 429, 5xx.

### 1.2 무료 모델 자동 탐지

- `GET /api/v1/images/models`에서 ID가 `:free`로 끝나거나, endpoints 가격이 모두 0인 모델을 E2로 분류합니다. 키 없이 조회할 수 있습니다.
- 주의: `/api/v1/models`의 `pricing.prompt/completion`이 0인 유료 이미지 모델이 많습니다(장당 과금 모델). **가격 0 판정은 Images API endpoints의 `pricing`으로만** 합니다.

### 1.3 유료 기본 모델 후보 (오늘 가격)

| 슬롯 | 후보 | 가격 | 지원 기능 |
|---|---|---|---|
| 고품질 | `openai/gpt-image-2` | 토큰 과금(출력 이미지 $30/100만 토큰). 품질·크기에 따라 장당 대략 수 센트~$0.13 | 투명 배경, 품질 단계, 참조 이미지, 글자 표현 |
| 균형 | `bytedance-seed/seedream-5-0-flash` | 장당 $0.018 | 투명 배경, 참조 이미지, 해상도, seed |
| 저가 | `black-forest-labs/flux-3-image-klein` | 768 $0.008, 1K $0.009, 2K $0.014 | 참조 이미지, 해상도, seed |
| (대안) | `recraft/recraft-v4.1-flash` | 장당 $0.007 | 비율만 |
| (대안) | `openai/gpt-image-1-mini` | 토큰 과금(gpt-image-2의 약 1/4) | 투명 배경, 품질 단계 |
| (대안) | `qwen/qwen-image-3` | 1K·2K $0.03 | 참조 이미지, seed |

- GPT Image 2는 토큰 과금이라 생성 전 금액을 정확히 알 수 없습니다. 설정의 장당 예상 단가(기본 $0.05, quality medium 기준 추정)로 예산을 막고, 생성 후 `usage.cost`로 바꿉니다.

## 2. Gemini API (E3)

### 2.1 모델과 가격 (공식 가격표, 장당 USD)

| 모델 ID | 별칭 | 즉시 1K | 즉시 2K | 배치 1K | 비고 |
|---|---|---|---|---|---|
| `gemini-nano-banana-2.1` | Nano Banana 2.1 | 0.0336 | 0.0504 | **0.0168** | 새 프로젝트 권장. **기본값으로 제안** |
| `gemini-3.1-flash-lite-image` | Nano Banana 2 Lite | 0.0336 | – | 0.0168 | 가장 빠름. 참조 이미지 여러 장에는 약함 |
| `gemini-3.1-flash-image` | Nano Banana 2 | 0.067 | 0.101 | 표시 없음 | 이전 세대 |
| `gemini-3-pro-image` | Nano Banana Pro | 0.134 | 0.134 | 표시 없음 | 최고 품질, 가장 비쌈 |
| `gemini-2.5-flash-image` | Nano Banana | 0.039 | – | 0.0195 | 2027-03-15 종료 예정 |

- 이미지 모델에는 무료 티어가 없습니다(PRD와 같음).
- 문서마다 `-preview`가 붙은 ID가 섞여 있습니다. 키를 넣은 뒤 `GET /v1beta/models`로 실제 ID를 확인하는 "모델 목록 불러오기"를 M2에 넣습니다.

### 2.2 즉시 모드 호출 형식

```
POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
x-goog-api-key: <키>
```

```json
{
  "contents": [{ "parts": [{ "text": "..." }, { "inlineData": { "mimeType": "image/png", "data": "<참조 이미지 base64>" } }] }],
  "generationConfig": {
    "responseModalities": ["TEXT", "IMAGE"],
    "imageConfig": { "aspectRatio": "3:4", "imageSize": "1K" }
  }
}
```

- 응답 이미지: `candidates[0].content.parts[i].inlineData.{mimeType,data}`.
- 차단 사유: `finishReason`의 `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `NO_IMAGE` 등. 쉬운 말 오류로 바꿔 보여 줍니다.
- 비율: 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9 (2.1·3.1은 1:4, 4:1, 1:8, 8:1도 지원). 앱의 5개 비율은 모두 지원합니다.
- `imageConfig`의 정확한 위치는 문서 본문으로 끝까지 확인하지 못했습니다. M2에서 실제 키로 한 장 생성해 확정합니다.

### 2.3 배치 모드

- 제출: `POST /v1beta/models/{model}:batchGenerateContent`, 본문 `{ "batch": { "display_name", "input_config": { "requests": { "requests": [{ "request": {GenerateContentRequest}, "metadata": { "key": "<결과 id>" } }] } } } }`. 인라인 요청은 합계 약 20MB까지입니다.
- 상태 확인: `GET /v1beta/batches/{id}`. 상태: `JOB_STATE_PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `EXPIRED`(48시간 초과).
- 결과: 성공하면 `dest.inlinedResponses[]`(항목마다 `response` 또는 `error`). 결과 위치 표기가 문서 안에서 엇갈리므로 M3에서 실제로 확인합니다.
- 목표 처리 시간은 24시간 이내이고, 가격은 즉시 모드의 50%입니다.

## 3. Cloudflare Workers AI (E4)

| 모델 | 뉴런 단가 | 1024×1024 1장 추정 | 하루 10,000 뉴런으로 |
|---|---|---|---|
| `@cf/black-forest-labs/flux-1-schnell` | 512 타일당 4.80 + 스텝당 9.60 | 4타일×4.80 + 4스텝×9.60 = **약 58** | 약 170장 |
| `@cf/black-forest-labs/flux-2-klein-4b` | 출력 타일당 26.05, 입력 타일당 5.37 | 4타일×26.05 = **약 104** | 약 95장 |
| `@cf/black-forest-labs/flux-2-klein-9b` | 첫 1MP 1363.64 | **약 1,364** | 약 7장 |
| `@cf/black-forest-labs/flux-2-dev` | 스텝마다 출력 타일당 37.50 | 스텝 수에 비례, 매우 큼 | 적음 |

- 무료 한도: 하루 10,000 뉴런, UTC 0시(한국 오전 9시) 초기화. 넘으면 오류가 나고 요금은 청구되지 않습니다(유료 플랜일 때만 초과 요금).
- flux-1-schnell: 입력 `{ prompt (1~2048자), steps (최대 8, 기본 4) }`, 출력 `{ image: base64 }`(JPEG). 너비·높이를 받지 않아 항상 정사각형입니다.
- flux-2-klein-4b: 입력은 `multipart: { body, contentType }`(FormData). 너비·높이·참조 이미지 필드 이름은 공식 페이지에 없어 M2에서 실제로 확인합니다.
- 추천 기본값: **flux-1-schnell**(뉴런이 가장 적음). 비율이 꼭 필요한 프리셋(스플래시 9:16 등)에는 klein-4b를 고를 수 있게 합니다.

## 4. 남은 확인 사항 (실제 키가 있어야 확인 가능)

| 시점 | 확인할 것 |
|---|---|
| M1 | OpenRouter Images API로 3개 모델 실제 생성, `usage.cost` 값, GPT Image 2 장당 실제 비용 |
| M2 | Gemini `imageConfig` 위치와 모델 ID 목록, Cloudflare klein-4b 멀티파트 입력 필드, 실제 뉴런 소모량, 한도 초과 시 오류 코드 |
| M3 | Gemini 배치 결과 위치(`dest.inlinedResponses`), 배치 소요 시간 |
| M5 | Chrome·Edge에서 다운로드 폴더 연결 가능 여부 |

## 참고 자료

- OpenRouter 이미지 생성 문서: https://openrouter.ai/docs/guides/overview/multimodal/image-generation
- OpenRouter Images API: https://openrouter.ai/docs/api/api-reference/images/generate-an-image
- OpenRouter Unified Image API 소개: https://openrouter.ai/blog/announcements/image-api/
- OpenRouter 이미지 모델 목록 API: https://openrouter.ai/api/v1/images/models
- Gemini 이미지 생성: https://aistudio.google.com/docs/image-generation
- Gemini 가격: https://aistudio.google.com/docs/pricing
- Gemini 배치 API: https://aistudio.google.com/docs/batch-api
- Gemini Interactions API 개요: https://aistudio.google.com/docs/interactions-overview
- Gemini generateContent 참조: https://aistudio.google.com/api-reference/generate-content
- Cloudflare Workers AI 가격: https://developers.cloudflare.com/workers-ai/platform/pricing/
- Cloudflare flux-1-schnell: https://developers.cloudflare.com/workers-ai/models/flux-1-schnell/
- Cloudflare flux-2-klein-4b: https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/
- Cloudflare 무료 플랜 모델 제한 공지: https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/
