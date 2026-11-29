// Google Flow 연계 (PRD F6, 7.5). 앱은 Flow를 호출하지 않습니다. 프롬프트 복사, 새 탭 열기, 폴더 감시, 끌어다 놓기, 붙여 넣기만 합니다.

export const FLOW_URL = 'https://labs.google/fx/tools/flow';

const EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

const extOfName = (name) => String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';

/** 가져올 수 있는 이미지인지(png, jpg, webp). 형식 정보가 없으면 확장자로 봅니다. */
export function importMime(file) {
  const t = String(file?.type || '').toLowerCase();
  if (Object.values(EXT_MIME).includes(t)) return t;
  if (t && t !== 'application/octet-stream') return '';
  return EXT_MIME[extOfName(file?.name)] || '';
}

/** 파일 이름에서 확장자를 뗀 이름. 붙여 넣은 그림의 기본 이름(image.png 등)은 빈 문자열 */
export function baseName(name) {
  const s = String(name || '').replace(/\.[^.]+$/, '').trim();
  return /^(image|clipboard|unknown|blob)$/i.test(s) ? '' : s.slice(0, 80);
}

/** 파일 하나를 가리키는 표시(이름·수정 시각·크기). 덮어쓰면 달라집니다. */
const fileId = (e) => `${e.name}|${e.lastModified}|${e.size}`;

/**
 * 폴더 목록에서 새로 생긴 이미지를 고릅니다(순수 함수).
 * entries: [{ name, lastModified, size }]
 * seen: 이미 본(가져왔거나 연결할 때 있던) 파일 표시. 고른 파일을 넣습니다.
 * pending: 한 번 본 새 파일. 다음 확인에서도 크기·수정 시각이 같으면(다 써졌으면) 고릅니다.
 * 수정 시각은 따지지 않습니다(옛 그림을 옮겨 넣어도 새 파일로 봅니다). 오래된 것부터 돌려줍니다.
 */
export function pickNewFiles(entries, { seen, pending }) {
  const out = [];
  const now = new Set();
  for (const e of entries) {
    if (!EXT_MIME[extOfName(e.name)]) continue; // .crdownload 등 내려받는 중인 파일 제외
    const id = fileId(e);
    if (seen.has(id) || !(e.size > 0)) continue;
    now.add(id);
    if (pending.has(id)) { seen.add(id); out.push(e); }
  }
  // 이번에 처음 본 것만 남겨 다음 확인을 기다립니다(쓰는 중에 바뀐 것은 새 표시로 다시 기다림).
  pending.clear();
  for (const id of now) if (!seen.has(id)) pending.add(id);
  return out.sort((a, b) => a.lastModified - b.lastModified);
}

/**
 * 연결한 폴더를 주기적으로 읽어 새 이미지를 알려 줍니다.
 * 연결할 때 이미 있던 파일은 가져오지 않습니다(seen을 넘기면 이어서 씁니다).
 * 잠깐의 읽기 오류는 3번 연속일 때만 알리고, 권한이 사라지거나 폴더가 없어지면 바로 알립니다.
 * @returns {{ stop(): void, check(): Promise<void>, seen: Set<string> }}
 */
export function watchFolder(handle, { onFiles, onError, intervalMs = 2000, seen = null }) {
  const known = seen || new Set();
  const pending = new Set();
  let timer = 0;
  let stopped = false;
  let busy = null;
  let first = !seen;
  let errors = 0;

  async function list() {
    const entries = [];
    for await (const h of handle.values()) {
      if (h.kind !== 'file') continue;
      if (!EXT_MIME[extOfName(h.name)]) continue;
      try {
        const f = await h.getFile();
        entries.push({ name: h.name, lastModified: f.lastModified, size: f.size, file: f });
      } catch { /* 다른 프로그램이 쓰는 중 */ }
    }
    return entries;
  }

  async function tick() {
    if (stopped) return;
    try {
      const entries = await list();
      errors = 0;
      if (first) {
        // 처음 본 목록은 이미 있던 파일로 표시만 합니다.
        first = false;
        for (const e of entries) known.add(fileId(e));
        return;
      }
      const fresh = pickNewFiles(entries, { seen: known, pending });
      if (fresh.length && !stopped) await onFiles(fresh.map((e) => e.file));
    } catch (err) {
      if (stopped) return;
      errors++;
      if (err?.name === 'NotAllowedError' || err?.name === 'NotFoundError' || errors >= 3) onError?.(err);
    }
  }

  function check() {
    // 겹쳐 읽지 않습니다.
    if (!busy) busy = tick().finally(() => { busy = null; });
    return busy;
  }

  const loop = async () => {
    await check();
    if (!stopped) timer = setTimeout(loop, intervalMs);
  };
  loop();

  return {
    check,
    seen: known,
    stop() { stopped = true; clearTimeout(timer); },
  };
}
