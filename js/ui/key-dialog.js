// API 키 입력 대화상자 (DESIGN.md 6.8, PRD F0)
// 입력한 키는 keys.js 메모리에만 넣습니다. 입력칸 값은 대화상자를 닫을 때 지웁니다.

import { h, icon, replace } from '../dom.js';
import * as keys from '../keys.js';
import { createOpenRouterAdapter } from '../engines/openrouter.js';
import { createGeminiAdapter } from '../engines/gemini.js';
import { createCloudflareAdapter } from '../engines/cloudflare.js';

const ROWS = [
  { id: 'openrouter', label: 'OpenRouter', hint: '사용 한도를 건 전용 키 권장', placeholder: 'sk-or-v1-…' },
  { id: 'gemini', label: 'Gemini', hint: '결제가 연결된 프로젝트의 키(이미지 모델은 무료 등급 없음)', placeholder: 'AIza…' },
  { id: 'cloudflare', label: 'Cloudflare Worker 토큰', hint: 'Worker의 APP_TOKEN 값. Worker 주소는 설정에 저장', placeholder: 'APP_TOKEN 값' },
];

/** 임시 값으로 연결을 확인합니다(확인만 하고 저장하지 않음). */
async function check(id, value, getWorkerUrl) {
  const getKey = () => value;
  if (id === 'openrouter') return createOpenRouterAdapter({ getKey }).checkConnection();
  if (id === 'gemini') return createGeminiAdapter({ getKey }).checkConnection();
  return createCloudflareAdapter({ getKey, getWorkerUrl }).checkConnection();
}

let current = null; // { dlg, promise }

/** 열고, [이번 작업에 사용]이면 true, 취소면 false로 끝나는 Promise를 돌려줍니다. 이미 열려 있으면 그 Promise를 돌려줍니다. */
export function openKeyDialog(opts = {}) {
  if (current?.dlg.open) return current.promise;
  const dlg = h('dialog', { class: 'dlg', 'aria-labelledby': 'key-dlg-title' });
  document.body.append(dlg);
  const promise = buildKeyDialog(dlg, opts);
  current = { dlg, promise };
  return promise;
}

function buildKeyDialog(dlg, { focus = 'openrouter', reason = '', getWorkerUrl = () => '' }) {

  const inputs = new Map();
  const msgs = new Map();

  function row(r) {
    const msg = h('div', { class: 'key-msg', role: 'status' });
    msgs.set(r.id, msg);
    const wrap = h('div', { class: 'key-row' },
      h('div', { class: 'key-row-label' }, r.label, h('small', null, r.hint),
        r.id === 'cloudflare' ? h('small', null, getWorkerUrl() ? `Worker 주소: ${getWorkerUrl()}` : 'Worker 주소가 아직 없습니다. 설정 > Cloudflare에서 넣어 주세요.') : null));
    if (keys.hasKey(r.id)) {
      wrap.append(h('div', { class: 'key-line' },
        h('span', { class: 'key-set' }, `입력됨 · ${keys.maskKey(r.id)}`),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => {
          msg.textContent = '확인 중…'; msg.removeAttribute('data-ok');
          const res = await check(r.id, keys.getKey(r.id), getWorkerUrl);
          msg.textContent = res.message; msg.dataset.ok = String(res.ok);
        } }, '연결 확인'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { keys.clearKey(r.id); rebuild(); } }, '지우기')), msg);
      return wrap;
    }
    const input = h('input', {
      class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off',
      'aria-label': `${r.label} 키`, placeholder: r.placeholder, id: `key-${r.id}`,
      'data-lpignore': 'true', 'data-1p-ignore': 'true',
    });
    inputs.set(r.id, input);
    const eye = h('button', { type: 'button', class: 'eye-btn', 'aria-label': '키 보기', 'aria-pressed': 'false' }, icon('eye', 18));
    eye.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      eye.setAttribute('aria-label', show ? '키 숨기기' : '키 보기');
      eye.setAttribute('aria-pressed', String(show));
      replace(eye, icon(show ? 'eyeOff' : 'eye', 18));
    });
    wrap.append(h('div', { class: 'key-line' },
      h('span', { class: 'key-input-wrap' }, input, eye),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => {
        const v = input.value.trim();
        if (!v) { msg.textContent = '키를 먼저 넣어 주세요.'; msg.dataset.ok = 'false'; return; }
        msg.textContent = '확인 중…'; msg.removeAttribute('data-ok');
        const res = await check(r.id, v, getWorkerUrl);
        msg.textContent = res.message; msg.dataset.ok = String(res.ok);
      } }, '연결 확인')), msg);
    return wrap;
  }

  function rebuild() {
    // 아직 적용하지 않은 입력값은 다시 그릴 때 유지합니다.
    const pending = new Map([...inputs].map(([k, el]) => [k, el.value]));
    inputs.clear();
    msgs.clear();
    replace(dlg, h('form', { method: 'dialog', class: 'dlg-inner', onsubmit: (e) => { e.preventDefault(); apply(); } },
      h('h2', { class: 'dlg-title', id: 'key-dlg-title' }, 'API 키 입력'),
      reason ? h('div', { class: 'dlg-reason' }, reason) : null,
      h('p', { class: 'dlg-note' }, '키는 이 탭의 메모리에만 있고, 새로 고치거나 탭을 닫으면 지워집니다. 브라우저가 비밀번호 저장을 제안하면 "저장 안 함"을 골라 주세요.'),
      ROWS.map(row),
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => dlg.close('cancel') }, '취소'),
        h('button', { type: 'submit', class: 'btn btn-primary' }, '이번 작업에 사용'))));
    for (const [k, v] of pending) if (inputs.has(k)) inputs.get(k).value = v;
  }

  function apply() {
    for (const [id, input] of inputs) if (input.value.trim()) keys.setKey(id, input.value);
    dlg.close('ok');
  }

  rebuild();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      for (const input of inputs.values()) input.value = '';
      const ok = dlg.returnValue === 'ok';
      dlg.remove();
      resolve(ok);
    }, { once: true });
    dlg.showModal();
    (inputs.get(focus) || dlg.querySelector('input, button'))?.focus();
  });
}
