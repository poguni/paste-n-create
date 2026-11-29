// M5: Flow 연계(가져오기 판별, 폴더 감시의 새 파일 고르기)와 기준 이미지(F12) 요청
import test from 'node:test';
import assert from 'node:assert/strict';
import { importMime, baseName, pickNewFiles, FLOW_URL } from '../js/flow.js';
import { buildImageRequest } from '../js/engines/openrouter.js';
import { buildGeminiRequest } from '../js/engines/gemini.js';
import { createRunner } from '../js/runner.js';
import { createLimiter } from '../js/queue.js';
import { isFreeEngine } from '../js/cost.js';

test('가져오기: PNG·JPG·WebP만 받고, 형식 정보가 없으면 확장자로 본다', () => {
  assert.equal(importMime({ type: 'image/png', name: 'a.png' }), 'image/png');
  assert.equal(importMime({ type: 'image/jpeg', name: 'a.jpg' }), 'image/jpeg');
  assert.equal(importMime({ type: '', name: 'Flow_Image.WEBP' }), 'image/webp');
  assert.equal(importMime({ type: 'application/octet-stream', name: 'x.jpeg' }), 'image/jpeg');
  assert.equal(importMime({ type: 'image/gif', name: 'a.gif' }), '');
  assert.equal(importMime({ type: 'text/plain', name: 'a.png' }), '');
  assert.equal(importMime({ type: '', name: 'a.png.crdownload' }), '');
});

test('가져오기: 파일 이름은 확장자를 떼고, 붙여 넣기 기본 이름은 비운다', () => {
  assert.equal(baseName('dragonfly_final.png'), 'dragonfly_final');
  assert.equal(baseName('image.png'), '');
  assert.equal(baseName('Clipboard.jpg'), '');
  assert.equal(baseName('잠자리 그림.webp'), '잠자리 그림');
});

test('폴더 감시: 두 번 연속 같은(다 써진) 새 이미지만 한 번씩 고르고, 수정 시각이 옛날이어도 고른다', () => {
  const seen = new Set(['old.png|500|10']); // 연결할 때 있던 파일
  const pending = new Set();
  const list = [
    { name: 'old.png', lastModified: 500, size: 10 },
    { name: 'b.png', lastModified: 2000, size: 10 },
    { name: 'moved.webp', lastModified: 100, size: 10 }, // 탐색기로 옮겨 넣은 옛 그림
    { name: 'c.png.crdownload', lastModified: 2500, size: 10 },
    { name: 'notes.txt', lastModified: 2500, size: 10 },
    { name: 'empty.jpg', lastModified: 2600, size: 0 },
  ];
  assert.deepEqual(pickNewFiles(list, { seen, pending }), []); // 처음 본 것은 다음 확인까지 기다림
  assert.deepEqual(pickNewFiles(list, { seen, pending }).map((e) => e.name), ['moved.webp', 'b.png']);
  // 쓰는 중이던 파일은 크기가 바뀌면 다시 기다렸다가 고르고, 덮어쓴 파일도 새로 고른다.
  const again = [...list.filter((e) => e.name !== 'empty.jpg'), { name: 'empty.jpg', lastModified: 2700, size: 99 }, { name: 'b.png', lastModified: 3000, size: 12 }];
  assert.deepEqual(pickNewFiles(again, { seen, pending }), []);
  assert.deepEqual(pickNewFiles(again, { seen, pending }).map((e) => e.name), ['empty.jpg', 'b.png']);
  assert.deepEqual(pickNewFiles(again, { seen, pending }), []);
});

test('Flow 주소와 가져온 이미지는 무료 엔진으로 센다', () => {
  assert.match(FLOW_URL, /^https:\/\/labs\.google\//);
  assert.equal(isFreeEngine('flow'), true);
  assert.equal(isFreeEngine('import'), true);
});

const REF = { mime: 'image/jpeg', data: 'QUJD' };

test('기준 이미지: OpenRouter는 input_references를 받는 모델에만 넣는다', () => {
  const withRef = buildImageRequest({ model: 'm', prompt: 'p', aspect: '1:1', reference: REF }, { params: ['aspect_ratio', 'input_references'], aspects: [] });
  assert.deepEqual(withRef.input_references, [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }]);
  const noSupport = buildImageRequest({ model: 'm', prompt: 'p', aspect: '1:1', reference: REF }, { params: ['aspect_ratio'], aspects: [] });
  assert.equal('input_references' in noSupport, false);
  // 모델 정보가 없으면(목록을 못 불러옴) 보내지 않는다.
  assert.equal('input_references' in buildImageRequest({ model: 'm', prompt: 'p', aspect: '1:1', reference: REF }, undefined), false);
});

test('기준 이미지: Gemini는 글자 뒤에 inlineData로 붙인다', () => {
  assert.deepEqual(buildGeminiRequest({ prompt: 'a', aspect: '1:1', reference: REF }).contents[0].parts,
    [{ text: 'a' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }]);
  assert.deepEqual(buildGeminiRequest({ prompt: 'a', aspect: '1:1', reference: null }).contents[0].parts, [{ text: 'a' }]);
});

function runnerWith(getReference, generate) {
  const results = new Map();
  const runner = createRunner({
    limiter: createLimiter(() => 2), limiterKey: () => 'k', adapterFor: () => ({ generate }),
    getResult: (id) => results.get(id), getReference, retry: { delays: [1], sleep: async () => {} },
  });
  return { results, runner };
}

test('실행기: refId가 있는 결과만 기준 이미지를 읽어 함께 보낸다', async () => {
  const jobs = [];
  const { results, runner } = runnerWith(async (r) => (r.refId === 'ref' ? REF : null), async (job) => { jobs.push(job); return { blob: null }; });
  results.set('a', { id: 'a', engine: 'gemini', status: 'queued', model: 'm', finalPrompt: 'p', aspect: '1:1', refId: 'ref' });
  results.set('b', { id: 'b', engine: 'gemini', status: 'queued', model: 'm', finalPrompt: 'p', aspect: '1:1', refId: null });
  await Promise.all([runner.run('a'), runner.run('b')]);
  assert.deepEqual(jobs.find((j) => j.reference)?.reference, REF);
  assert.equal(jobs.filter((j) => 'reference' in j).length, 1);
});

test('실행기: 기준 이미지를 읽지 못하면 없이 보내고, 읽는 사이 취소하면 요청하지 않는다', async () => {
  let calls = 0;
  const t1 = runnerWith(async () => { throw new Error('gone'); }, async (job) => { calls++; assert.equal(job.reference, null); return {}; });
  t1.results.set('a', { id: 'a', engine: 'gemini', status: 'queued', model: 'm', finalPrompt: 'p', aspect: '1:1', refId: 'x' });
  assert.equal((await t1.runner.run('a')).kind, 'done');
  assert.equal(calls, 1);

  let release;
  const t2 = runnerWith(() => new Promise((r) => { release = r; }), async () => { calls++; return {}; });
  t2.results.set('b', { id: 'b', engine: 'gemini', status: 'queued', model: 'm', finalPrompt: 'p', aspect: '1:1', refId: 'x' });
  let started = false;
  const p = t2.runner.run('b', { onStart: () => { started = true; } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(started, false); // 읽는 동안은 아직 '생성 중'이 아님(탭을 닫아도 비용 기록 없음)
  t2.runner.cancel('b');
  release(REF);
  assert.equal((await p).kind, 'skipped'); // 보내지 않음
  assert.equal(started, false);
  assert.equal(calls, 1);
});
