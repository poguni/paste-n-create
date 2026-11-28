// 배경 제거 Web Worker (PRD F7). 화면이 멈추지 않도록 여기서 @imgly/background-removal을 실행합니다.
// 라이브러리는 처음 쓸 때 jsDelivr에서(버전 고정), AI 모델은 IMG.LY 서버에서 내려받습니다. 이미지는 밖으로 보내지 않습니다.
// 라이선스: @imgly/background-removal은 AGPL-3.0입니다.

const LIB_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
let lib = null;
let gpuBroken = false;

self.onmessage = async (e) => {
  const { id, blob, model } = e.data || {};
  const progress = (key, current, total) => self.postMessage({ id, type: 'progress', key, current, total });
  try {
    if (!lib) lib = await import(LIB_URL);
    const run = (device) => lib.removeBackground(blob, {
      model,
      device,
      output: { format: 'image/png' },
      // 모델 조각은 내용이 바뀌지 않으므로 브라우저 캐시를 그대로 써서 한 번만 내려받습니다.
      fetchArgs: { cache: 'force-cache' },
      progress,
    });
    const useGpu = !gpuBroken && 'gpu' in navigator;
    let out;
    try {
      out = await run(useGpu ? 'gpu' : 'cpu');
    } catch (err) {
      if (!useGpu) throw err;
      // WebGPU에서 실패하면 일반 방식(WASM)으로 한 번 더 합니다.
      gpuBroken = true;
      out = await run('cpu');
    }
    self.postMessage({ id, type: 'done', blob: out });
  } catch (err) {
    self.postMessage({ id, type: 'error', message: String(err?.message || err).slice(0, 300) });
  }
};
