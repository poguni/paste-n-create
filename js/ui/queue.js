// 일괄 생성 대기열 표 (PRD F4, DESIGN.md 6.7): 번호, 이름, 엔진, 상태, 비용 + 일시 정지·재개·취소·실패만 다시 시도

import { h, icon, replace } from '../dom.js';
import { fmtUsd, isFreeEngine } from '../cost.js';

const STATUS = { queued: '대기', running: '생성 중', done: '완료', failed: '실패' };

function statusText(r, paused) {
  if (r.status === 'running' && r.engine === 'gemini-batch') return r.batchName ? '배치 처리 중' : '배치 제출 중';
  if (r.status === 'queued' && paused) return '일시 정지';
  return STATUS[r.status] || r.status;
}

function costText(r) {
  if (r.status !== 'done') return '–';
  if (r.engine === 'cloudflare') return `약 ${r.neuronsPerImage}뉴런`;
  if (isFreeEngine(r.engine)) return '무료';
  return `$${fmtUsd(r.costUsd)}${r.costIsEstimate ? '(추정)' : ''}`;
}

export function renderQueue(el, ctx) {
  const { state, actions } = ctx;
  const jobs = ctx.jobList();
  const jobId = state.jobId && jobs.some((j) => j.id === state.jobId) ? state.jobId : jobs[0]?.id;
  if (!jobId) {
    replace(el, h('div', { class: 'queue-empty' },
      h('b', null, '아직 시작한 일괄 작업이 없습니다.'),
      '목록이나 CSV를 넣고 [시작]을 누르면 여기에 대기열이 나옵니다.',
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => actions.setInputMode(state.batchInput) }, '입력으로 돌아가기')));
    return;
  }
  const s = ctx.jobStats(jobId);
  const rs = state.results.filter((r) => r.jobId === jobId);
  const open = s.queued + s.running;

  const jobPick = jobs.length > 1
    ? h('select', { class: 'select select-sm queue-job', 'aria-label': '작업 고르기', 'data-fk': 'job', onchange: (e) => actions.selectJob(e.target.value) },
      jobs.map((j) => h('option', { value: j.id, selected: j.id === jobId }, j.label)))
    : h('span', { class: 'queue-job-label' }, jobs[0].label);

  const stats = [`${s.total}장`, `완료 ${s.done}`, s.running && `생성 중 ${s.running}`, s.queued && `대기 ${s.queued}`, s.failed && `실패 ${s.failed}`, s.usd > 0 && `$${fmtUsd(s.usd)}`]
    .filter(Boolean).join(' · ');

  const btns = [];
  if (s.queued) {
    btns.push(s.paused
      ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', 'data-fk': 'resume', onclick: () => actions.resumeJob(jobId) }, '재개')
      : h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'pause', onclick: () => actions.pauseJob(jobId) }, '일시 정지'));
  }
  if (open) btns.push(h('button', { type: 'button', class: 'btn btn-sm btn-danger', 'data-fk': 'cancel-job', onclick: () => actions.cancelJob(jobId) }, '남은 작업 취소'));
  if (s.failed) btns.push(h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'retry-failed', onclick: () => actions.retryFailed(jobId) }, `실패만 다시 시도 · ${s.failed}`));
  if (s.batchWaiting) {
    btns.push(h('button', { type: 'button', class: 'btn btn-sm', 'data-fk': 'check-batch', disabled: state.batchChecking, onclick: () => actions.checkBatches() },
      icon('refresh', 14), state.batchChecking ? '확인 중…' : '배치 지금 확인'));
  }

  const note = s.batchWaiting
    ? h('p', { class: 'queue-note' }, !ctx.keys.hasKey('gemini')
      ? 'Gemini 배치 결과를 받으려면 Gemini 키가 필요합니다. [배치 지금 확인]을 누르면 키 입력 창이 열립니다.'
      : `Gemini 배치는 1분마다 확인합니다. 길게는 24시간 걸리며, 탭을 닫아도 다시 열면 이어서 받습니다.${state.batchCheckedAt ? ` 마지막 확인 ${new Date(state.batchCheckedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : ''}`)
    : null;

  const rows = rs.map((r, i) => h('tr', {
    'data-status': r.status, 'aria-current': r.id === state.currentId ? 'true' : false,
    onclick: () => { actions.select(r.id); document.querySelector(`.card[data-id="${CSS.escape(r.id)}"]`)?.scrollIntoView({ block: 'nearest' }); },
  },
  h('td', { class: 'num' }, String(i + 1)),
  h('td', { class: 'q-name', title: r.prompt }, r.name || r.prompt),
  h('td', { class: 'q-engine' }, r.modelLabel),
  h('td', { class: 'q-status', title: r.error || r.retryNote || '' }, h('span', { class: 'q-dot', 'aria-hidden': 'true' }), statusText(r, s.paused),
    r.status === 'failed' && r.error ? h('span', { class: 'q-err' }, r.error) : null),
  h('td', { class: 'num q-cost' }, costText(r))));

  // 진행 중에는 자주 다시 그리므로 표의 스크롤 위치를 지킵니다.
  const prevScroll = el.querySelector('.queue-table-wrap')?.scrollTop || 0;
  replace(el,
    h('div', { class: 'queue-head' },
      jobPick,
      h('span', { class: 'queue-stats num', 'aria-live': 'polite' }, stats),
      h('div', { class: 'queue-btns' }, btns)),
    note,
    h('div', { class: 'queue-table-wrap', tabindex: '0', 'aria-label': '대기열 표' },
      h('table', { class: 'table queue-table' },
        h('thead', null, h('tr', null, ['#', '이름', '엔진', '상태', '비용'].map((t) => h('th', null, t)))),
        h('tbody', null, rows))));
  const wrap = el.querySelector('.queue-table-wrap');
  if (wrap) wrap.scrollTop = prevScroll;
}
