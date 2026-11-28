// 토스트 (DESIGN.md 6.9): 오른쪽 아래, 3초 표시. 오류는 사용자가 닫을 때까지 유지.

import { h, icon } from '../dom.js';

let box = null;

export function toast(message, { kind = 'info', action = null, onClose = null } = {}) {
  if (!box) {
    box = h('div', { class: 'toasts', role: 'region', 'aria-label': '알림' });
    document.body.append(box);
  }
  const close = () => { if (!el.isConnected) return; el.remove(); onClose?.(); };
  const el = h('div', { class: 'toast', dataset: { kind }, role: kind === 'error' ? 'alert' : 'status' },
    kind === 'error' ? h('span', { class: 'toast-icon' }, icon('warn', 18)) : null,
    h('span', { class: 'toast-msg' }, message),
    action ? h('button', { type: 'button', class: 'link-btn', onclick: () => { close(); action.run(); } }, action.label) : null,
    h('button', { type: 'button', class: 'toast-close', 'aria-label': '알림 닫기', onclick: close }, icon('close', 16)));
  box.append(el);
  if (kind !== 'error') setTimeout(close, 3000);
}
