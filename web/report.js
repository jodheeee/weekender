// 월요 보고서 화면. 보고서 데이터(JSON)를 받아 화면 조각을 만든다.
// 데이터 형식은 docs/SPEC.md의 "월요 보고서" 장에 적혀 있다.

const STATUS = {
  done: { label: '완료', className: 'status-done' },
  partial: { label: '부분 완료', className: 'status-partial' },
  failed: { label: '실패', className: 'status-failed' },
};

// head: 맨 위 판(제목 아래)에 들어갈 조각, body: 그 아래에 놓일 판들
// onAnswer(질문 번호, 고른 답): "확인이 필요한 내용"에서 답을 골랐을 때 부른다.
export function renderReport(report, isSample, { onAnswer } = {}) {
  // 아직 만들어지지 않은 이번 주말: 맨 위 판에 기간과 만들어질 때만 적는다.
  if (report.pending) {
    const wrap = el('div', 'report-headline');
    wrap.append(
      el('p', 'report-period', `${formatDay(report.period.start)} – ${formatDay(report.period.end)} 작업`),
      el('p', 'report-summary', `${formatDay(report.due)} ${String(report.hour ?? 9).padStart(2, '0')}:00에 자동으로 만들어집니다.`),
    );
    return { head: [wrap], body: [] };
  }
  return {
    head: [headline(report, isSample)],
    body: [
      reviewPanel(report.needsReview || [], isSample || !report.id ? null : onAnswer),
      tasksPanel(report.tasks || []),
      carriedPanel(report.carriedOver || []),
    ].filter(Boolean),
  };
}

// ── 맨 위: 기간, 한 줄 요약, 건수 ──────────────────────────

function headline(report, isSample) {
  const wrap = el('div', 'report-headline');

  const period = el('p', 'report-period', `${formatDay(report.period.start)} – ${formatDay(report.period.end)} 작업`);
  if (isSample) period.append(' ', el('span', 'mark mark-sample', '예시 보고서'));
  wrap.append(period);

  const counts = report.counts || countByStatus(report.tasks || []);
  const tiles = el('dl', 'tiles');
  for (const key of ['done', 'partial', 'failed']) {
    const tile = el('div', `tile ${STATUS[key].className}`);
    tile.append(el('dt', '', STATUS[key].label), el('dd', '', String(counts[key] ?? 0)));
    tiles.append(tile);
  }
  wrap.append(tiles);

  // 한 줄 요약은 건수 카드 아래에 둔다. 숫자를 먼저 보고 풀이를 읽는다.
  // 건수는 위 카드에 있으므로 여기서는 한 줄로만 적는다.
  const total = (report.tasks || []).length;
  const open = (report.needsReview || []).filter((q) => !q.answer).length;
  const line = [`확정 ${total}건 중 ${counts.done ?? 0}건 완료`];
  if (open) line.push(`확인 필요 ${open}건`);
  if (report.note) line.push(report.note);
  const summary = el('p', 'report-summary', line.join(' · '));
  summary.title = summary.textContent;
  wrap.append(summary);

  return wrap;
}

function countByStatus(tasks) {
  const counts = { done: 0, partial: 0, failed: 0 };
  for (const task of tasks) if (task.status in counts) counts[task.status] += 1;
  return counts;
}

// ── 확인이 필요한 내용 ─────────────────────────────────────
// 보고서에서 사람이 해야 할 일은 이것뿐이므로 가장 위에 둔다.

export const CHECK_ICON = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 8.6l3 3 6.2-7.2"/></svg>';

// 답을 고르면 그 답이 Work에 업무로 등록된다. 한 번 고른 답은 바꾸지 않는다.
function reviewPanel(reviews, onAnswer) {
  if (!reviews.length) return null;
  const panel = el('section', 'panel');
  const open = reviews.filter((r) => !r.answer).length;
  panel.append(el('h2', '', open ? `확인이 필요한 내용 ${open}건` : '확인이 필요한 내용'));

  const list = el('ul', 'reviews');
  for (const [index, review] of reviews.entries()) {
    const li = el('li', review.answer ? 'review review-answered' : 'review');
    li.append(el('p', 'review-task', review.task), el('p', 'review-question', review.question));
    if (review.context) li.append(el('p', 'review-context', review.context));

    const options = el('div', 'review-options');
    for (const option of review.options || []) {
      const button = el('button', '', option);
      button.type = 'button';
      if (review.answer) {
        button.disabled = true;
        if (option === review.answer) {
          button.className = 'chosen';
          button.insertAdjacentHTML('afterbegin', CHECK_ICON);
        }
      } else if (onAnswer) {
        button.addEventListener('click', async () => {
          for (const b of options.querySelectorAll('button')) b.disabled = true;
          button.className = 'chosen';
          await onAnswer(index, option);
        });
      } else {
        button.disabled = true;
        button.title = '예시 화면에서는 동작하지 않습니다';
      }
      options.append(button);
    }
    if (review.answer) options.append(el('span', 'review-registered', 'Work에 등록됨'));
    li.append(options);
    list.append(li);
  }
  panel.append(list);
  return panel;
}

// ── 항목별 결과 ────────────────────────────────────────────

function tasksPanel(tasks) {
  if (!tasks.length) return null;
  const panel = el('section', 'panel');
  panel.append(el('h2', '', '항목별 결과'));

  const list = el('div', 'results');
  for (const task of tasks) list.append(taskCard(task));
  panel.append(list);
  return panel;
}

// 보조 모델의 리뷰와 주 모델의 대응. 결론을 먼저, 그 아래에 오간 지적과 답을 적는다.
const REVIEW_VERDICT = { approved: '승인', disputed: '합의되지 않음', unavailable: '리뷰하지 못함' };

function reviewTrail(review) {
  const wrap = el('div', 'review-trail');
  const head = [review.by, REVIEW_VERDICT[review.verdict] || review.verdict].filter(Boolean).join(' · ');
  wrap.append(el('p', '', [head, review.summary, review.note].filter(Boolean).join(' — ')));
  for (const [index, round] of (review.rounds || []).entries()) {
    const list = el('ul', 'result-changes');
    for (const issue of round.issues) {
      const li = el('li', '', issue);
      const reply = round.replies.find((r) => r.issue === issue);
      if (reply) li.append(el('span', 'review-reply', `${reply.action === 'fixed' ? '고침' : '고치지 않음'}: ${reply.note}`));
      list.append(li);
    }
    wrap.append(el('p', 'review-round', `${index + 1}차 지적`), list);
  }
  return wrap;
}

// 업무 카드. 양식은 고정이다: 항목과 순서가 항상 같고, 비어 있으면 비었다고 적는다.
//   한 줄 결과 → 단계 → 막힌 이유(완료가 아닐 때) → 바꾼 것 → 검증 → 관점별 점검 → 리뷰 → 실행기 확인
const ASPECT = { code: '기존 소스코드', policy: '정책', effects: '영향 범위', security: '보안·취약점' };
const CHECK = { applies: '해당', none: '해당 없음', unknown: '확인 못 함' };

// 예전 양식(버전 1)의 보고서도 같은 모양으로 보이게 맞춘다.
function normalize(task) {
  const old = task.verified === undefined;
  return {
    ...task,
    subtasks: task.subtasks || [],
    changes: task.changes || [],
    verified: task.verified || (task.verification ? [task.verification] : []),
    unverified: task.unverified || [],
    checks: Object.keys(ASPECT).map((aspect) => (task.checks || []).find((c) => c.aspect === aspect) || { aspect, status: 'unknown', note: '' }),
    facts: task.facts || { branch: task.branch || null, changedFiles: null, outputs: task.output ? String(task.output).split(', ') : [], notes: [] },
    old,
  };
}

function lines(items, empty) {
  if (!items.length) return el('p', 'result-empty', empty);
  const list = el('ul', 'result-changes');
  for (const item of items) list.append(el('li', '', item));
  return list;
}

function taskCard(raw) {
  const task = normalize(raw);
  const status = STATUS[task.status] || STATUS.failed;
  const card = el('details', 'result');
  // 손이 가야 하는 항목(부분 완료, 실패)은 펼쳐 둔다.
  card.open = task.status !== 'done';

  const summary = el('summary', '');
  summary.append(el('span', `status ${status.className}`, status.label), el('span', 'result-title', task.title));
  if (task.duration) summary.append(el('span', 'result-duration', task.duration));
  card.append(summary);

  const body = el('div', 'result-body');
  body.append(el('p', 'result-summary', task.summary || '결과 요약이 없습니다.'));
  for (const [key, label] of [['condition', '발생 조건'], ['symptom', '증상'], ['possibleCause', '추정 원인']]) {
    if (task[key]) body.append(field(label, el('p', '', task[key])));
  }
  if (task.status !== 'done') {
    if (task.reason) body.append(field('막힌 이유', el('p', '', task.reason)));
    if (task.carryOver) body.append(field('다음 조치', el('p', '', task.carryOver)));
  }

  if (task.subtasks.length) {
    const subs = el('ul', 'result-subtasks');
    for (const sub of task.subtasks) {
      const s = STATUS[sub.status] || STATUS.failed;
      const li = el('li', '');
      li.append(el('span', `status status-small ${s.className}`, s.label), el('span', '', sub.title));
      subs.append(li);
    }
    body.append(field('단계', subs));
  }

  body.append(field('바꾼 것', lines(task.changes, '바꾼 것 없음')));

  const verify = el('div', 'result-verify');
  verify.append(el('p', 'result-sub', '확인한 것'), lines(task.verified, '없음'));
  verify.append(el('p', 'result-sub', '확인하지 못한 것'), lines(task.unverified, '없음'));
  body.append(field('검증', verify));

  const checks = el('dl', 'result-checks');
  for (const check of task.checks) {
    const dd = el('dd', '');
    dd.append(el('span', `aspect-state aspect-${check.status}`, CHECK[check.status] || CHECK.unknown));
    if (check.note) dd.append(el('span', 'aspect-note', check.note));
    checks.append(el('dt', '', ASPECT[check.aspect]), dd);
  }
  body.append(field('관점별 점검', checks));

  body.append(field('리뷰', task.review ? reviewTrail(task.review) : el('p', 'result-empty', '리뷰 없음')));

  const facts = el('dl', 'result-checks');
  const fact = (name, value, code) => {
    const dd = el('dd', '');
    dd.append(el(code ? 'code' : 'span', code ? '' : 'aspect-note', value));
    facts.append(el('dt', '', name), dd);
  };
  fact('브랜치', task.facts.branch || '없음', Boolean(task.facts.branch));
  fact('바뀐 파일', task.facts.changedFiles === null ? '세지 않음' : `${task.facts.changedFiles}개`);
  fact('결과물', task.facts.outputs.length ? task.facts.outputs.join(', ') : '없음', task.facts.outputs.length > 0);
  for (const note of task.facts.notes || []) fact('참고', note);
  body.append(field('실행기 확인', facts));

  for (const capture of task.captures || []) body.append(captureFigure(capture));

  card.append(body);
  return card;
}

function field(label, content) {
  const wrap = el('div', 'result-field');
  wrap.append(el('h3', '', label), content);
  return wrap;
}

// UI를 바꾼 경우의 전후 캡쳐. 나란히 놓아 비교한다.
function captureFigure(capture) {
  const figure = el('figure', 'capture');
  if (capture.label) figure.append(el('figcaption', '', capture.label));

  const pair = el('div', 'capture-pair');
  for (const [key, label] of [['before', '변경 전'], ['after', '변경 후']]) {
    const side = el('div', 'capture-side');
    side.append(el('span', 'capture-tag', label));
    if (capture[key]) {
      const img = document.createElement('img');
      img.src = capture[key];
      img.alt = `${capture.label || '화면'} ${label}`;
      img.loading = 'lazy';
      // 누르면 크게 본다.
      const zoom = document.createElement('button');
      zoom.type = 'button';
      zoom.className = 'capture-zoom';
      zoom.title = '크게 보기';
      zoom.setAttribute('aria-label', img.alt + ' 크게 보기');
      zoom.append(img);
      zoom.addEventListener('click', () => openZoom(img.src, img.alt));
      side.append(zoom);
    } else {
      side.append(el('div', 'capture-empty', '캡쳐가 들어갈 자리'));
    }
    pair.append(side);
  }
  figure.append(pair);
  return figure;
}

// ── 못 한 것 ───────────────────────────────────────────────

function carriedPanel(carried) {
  if (!carried.length) return null;
  const panel = el('section', 'panel');
  panel.append(el('h2', '', '다음 주로 넘긴 것'));

  const list = el('ul', 'carried');
  for (const item of carried) {
    const li = el('li', '');
    li.append(el('p', 'carried-title', item.title), el('p', 'carried-reason', item.reason));
    list.append(li);
  }
  panel.append(list);
  return panel;
}

// ── 도우미 ─────────────────────────────────────────────────

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatDay(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('ko-KR', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  });
}

// ── 캡쳐 크게 보기 ──
// 캡쳐를 누르면 화면 가득 띄운다. 아무 곳이나 누르거나 Esc를 누르면 닫힌다.
let zoomDialog = null;
function openZoom(src, alt) {
  if (!zoomDialog) {
    zoomDialog = document.createElement('dialog');
    zoomDialog.className = 'zoom';
    zoomDialog.setAttribute('aria-label', '캡쳐 크게 보기');
    const figure = document.createElement('figure');
    figure.append(document.createElement('img'), document.createElement('figcaption'));
    zoomDialog.append(figure);
    zoomDialog.addEventListener('click', () => zoomDialog.close());
    document.body.append(zoomDialog);
  }
  const img = zoomDialog.querySelector('img');
  img.src = src;
  img.alt = alt;
  zoomDialog.querySelector('figcaption').textContent = alt;
  zoomDialog.showModal();
}
