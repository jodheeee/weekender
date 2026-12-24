import { readable, readableList, reportText, writingGuide } from './readability.js';
// 주말 실행기.
//
// 금요 브리핑에서 확정한 업무를 토요일 09:00부터 한 건씩 차례로 처리하고, 결과를 월요 보고서로 쓴다.
//
//   data/plan/<토요일>/<NN>-<id>.md   읽는 것: 작업 지시서 (브리핑이 확정할 때 쓴다)
//   data/runs/<토요일>/run.json       실행 기록. 업무별 상태와 결과
//   data/runs/<토요일>/<NN>-<id>/     업무 하나의 작업 폴더
//       output/                       문서·조사 결과물
//       <저장소 이름>/                코드 저장소의 작업 사본(git worktree). 끝나면 브랜치만 남기고 치운다
//   data/report/<월요일>.json         월요 보고서
//
// 지키는 것
// - 한 번에 한 건만 돌린다. 서버를 다른 사람과 같이 쓰기 때문이다.
// - 저장소의 원래 작업 폴더와 기본 브랜치는 건드리지 않는다. 업무마다 `weekender/<토요일>/<id>` 브랜치를
//   따로 만들어 거기에만 커밋한다. 병합도 푸시도 하지 않는다.
// - 작업자(AI)가 한 말을 그대로 믿지 않는다. 바뀐 파일과 결과물 파일은 실행기가 직접 세어 보고서에 적는다.
// - 월요일 09:00이 지나면 새 업무를 시작하지 않는다.
// - 보조 모델이 정해져 있으면 주 모델이 한 일을 보조 모델이 리뷰한다. 지적이 있으면 주 모델이 고치거나 반박하고,
//   보조 모델이 다시 본다. 그래도 합의되지 않은 점은 사람에게 묻는 것으로 남긴다.
//
// 환경 변수
//   WEEKENDER_REPOS         작업 디렉토리 목록 (server/workspaces.js). 업무마다 그중 하나를 고른다.
//   WEEKENDER_REVIEW_ROUNDS 리뷰를 몇 번까지 볼지. 기본 2 (리뷰 → 대응 → 다시 리뷰). 0이면 리뷰하지 않는다.
//   WEEKENDER_REVIEW_TIMEOUT 리뷰 한 번의 제한 시간(초). 기본 600.
//   WEEKENDER_RUN_TIMEOUT   업무 한 건의 제한 시간(초). 기본 3600.
//   WEEKENDER_RUN_ALLOW     Claude에게 허용할 셸 명령 (server/claude.js 참고).

import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ASPECTS, CHECKS_SCHEMA, CHECK_STATUS, aspectGuide, normalizeChecks } from './checks.js';

export class RunnerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const TIMEOUT = (Number(process.env.WEEKENDER_RUN_TIMEOUT) || 3600) * 1000;
const REVIEW_ROUNDS = process.env.WEEKENDER_REVIEW_ROUNDS === undefined ? 2 : Math.max(0, Number(process.env.WEEKENDER_REVIEW_ROUNDS) || 0);
const REVIEW_TIMEOUT = (Number(process.env.WEEKENDER_REVIEW_TIMEOUT) || 600) * 1000;
const MAX_DIFF = 60_000; // 리뷰어에게 보여 줄 변경 내용의 최대 글자 수
const END_HOUR = 9; // 월요일 09:00
const FINAL = ['done', 'partial', 'failed'];
const REPORT_FORMAT = 3;
// 문장 길이는 생성 권장치다. 긴 문장의 조건이나 예외를 잘라내지 않는다.
const LIMIT = { summary: 80, line: 120, changes: 10, checks: 6 };

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'summary', 'condition', 'symptom', 'possibleCause', 'steps', 'reason', 'changes', 'verified', 'unverified', 'checks', 'questions', 'carryOver'],
  properties: {
    status: { type: 'string', enum: FINAL },
    summary: { type: 'string' },
    condition: { type: 'string' },
    symptom: { type: 'string' },
    possibleCause: { type: 'string' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'status'],
        properties: { title: { type: 'string' }, status: { type: 'string', enum: FINAL } },
      },
    },
    reason: { type: 'string' },
    changes: { type: 'array', items: { type: 'string' } },
    verified: { type: 'array', items: { type: 'string' } },
    unverified: { type: 'array', items: { type: 'string' } },
    checks: CHECKS_SCHEMA,
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['question', 'context', 'options'],
        properties: {
          question: { type: 'string' },
          context: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    carryOver: { type: 'string' },
  },
};

// 주 모델이 리뷰에 답할 때는 작업 보고에 지적별 답을 더한다.
const REPLY_SCHEMA = {
  ...OUTPUT_SCHEMA,
  required: [...OUTPUT_SCHEMA.required, 'replies'],
  properties: {
    ...OUTPUT_SCHEMA.properties,
    replies: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['issue', 'action', 'note'],
        properties: { issue: { type: 'string' }, action: { type: 'string', enum: ['fixed', 'declined'] }, note: { type: 'string' } },
      },
    },
  },
};

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'issues'],
  properties: {
    verdict: { type: 'string', enum: ['approve', 'changes'] },
    summary: { type: 'string' },
    issues: { type: 'array', items: { type: 'string' } },
  },
};

export function createRunner({ store, providers, settings, briefing, workspaces, dataDir, onReport }) {
  const planDir = path.join(dataDir, 'plan');
  const runsDir = path.join(dataDir, 'runs');
  const reportDir = path.join(dataDir, 'report');

  const now = () => (process.env.WEEKENDER_FAKE_NOW ? new Date(process.env.WEEKENDER_FAKE_NOW) : new Date());
  const runFile = (date) => path.join(runsDir, date, 'run.json');

  let active = null; // 도는 중이면 { date, controller }

  async function readRecord(date) {
    return readJson(runFile(date));
  }

  async function writeRecord(record) {
    await mkdir(path.join(runsDir, record.saturday), { recursive: true });
    await writeFile(runFile(record.saturday), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  }

  // ── 상태 ──

  async function status() {
    // 실행이 월요일 아침까지 이어지면 "이번 주말"은 이미 다음 주로 넘어가 있으므로, 도는 실행이 있으면 그쪽을 본다.
    const date = active?.date || briefing.weekend().date;
    const plan = await readJson(path.join(planDir, `${date}.json`));
    const record = await readRecord(date);
    const running = active?.date === date;
    let state = 'none';
    if (running) state = 'running';
    else if (record) state = record.state === 'running' ? 'interrupted' : record.state; // 서버가 꺼져 끊긴 실행
    return {
      saturday: date,
      confirmed: Boolean(plan?.confirmedAt),
      running,
      state,
      model: record?.model || null,
      reviewer: record?.reviewer || null,
      startedAt: record?.startedAt || null,
      finishedAt: (!running && record?.finishedAt) || null,
      note: record?.note || null,
      report: record?.report || null,
      items: (record?.items || []).map((it) => ({ id: it.id, title: it.title, status: it.status, summary: it.summary || null })),
    };
  }

  const isRunning = () => Boolean(active);

  // ── 시작과 중단 ──

  // trigger: 'saturday' | 'manual' | 'resume'. 기다리지 않고 바로 돌아온다.
  async function start(trigger) {
    if (active) throw new RunnerError(409, '이미 실행 중입니다.');
    const { date } = briefing.weekend();
    const plan = await readJson(path.join(planDir, `${date}.json`));
    if (!plan?.confirmedAt) throw new RunnerError(409, '확정된 주말 계획이 없습니다. 브리핑에서 먼저 확정해 주세요.');

    const orders = (await readdir(path.join(planDir, date)).catch(() => []))
      .filter((n) => /^\d+-.+\.md$/.test(n))
      .sort();
    if (!orders.length) throw new RunnerError(409, '작업 지시서가 없습니다. 브리핑에서 다시 확정해 주세요.');

    let record = await readRecord(date);
    if (record) {
      // 끊겼던 업무는 처음부터 다시 한다. 끝난 업무는 다시 하지 않는다.
      // 사람이 중단해서 끊긴 업무도 다시 한다.
      for (const it of record.items) {
        if (!FINAL.includes(it.status) || it.aborted) Object.assign(it, { status: 'pending', reason: undefined, aborted: undefined });
      }
      if (!record.items.some((it) => it.status === 'pending')) throw new RunnerError(409, '이번 주말 작업은 이미 끝났습니다.');
    } else {
      record = { saturday: date, items: [] };
      for (const name of orders) {
        const dir = name.replace(/\.md$/, '');
        const order = await readFile(path.join(planDir, date, name), 'utf8');
        const title = /^# 작업 지시서: (.*)$/m.exec(order)?.[1] || dir;
        record.items.push({ id: dir.replace(/^\d+-/, ''), dir, title, status: 'pending' });
      }
    }
    Object.assign(record, {
      state: 'running',
      trigger,
      model: settings.role('work').provider,
      modelName: settings.role('work').model,
      reviewer: settings.role('review').provider || null,
      reviewerName: settings.role('review').model,
      startedAt: record.startedAt || now().toISOString(),
      finishedAt: null,
      note: null,
    });
    await writeRecord(record);

    const controller = new AbortController();
    active = { date, controller };
    run(record, controller.signal)
      .catch(async (err) => {
        console.error('주말 실행 중 오류:', err);
        record.state = 'stopped';
        record.note = '서버 오류로 실행이 멈췄습니다.';
        await writeRecord(record).catch(() => {});
      })
      .finally(() => {
        active = null;
      });
    return status();
  }

  // 지금 하던 업무를 끊고, 남은 업무는 시작하지 않는다.
  async function stop() {
    if (!active) throw new RunnerError(409, '실행 중이 아닙니다.');
    active.controller.abort();
    return status();
  }

  // 서버가 꺼져서 끊긴 실행이 있으면 이어서 한다. 서버가 뜰 때 한 번 부른다.
  async function resume() {
    const { date } = briefing.weekend();
    const record = await readRecord(date);
    if (record?.state !== 'running' || now() >= endOf(date)) return false;
    await start('resume');
    return true;
  }

  // ── 실행 ──

  // 역할에 정한 세부 모델로 부르도록 묶는다. 이름에도 모델을 붙여, 같은 회사의 두 모델을 구분한다.
  function bind(key, model) {
    const p = providers[key];
    const opts = (o) => (model ? { ...o, model } : o);
    return {
      name: model ? `${p.name} ${model}` : p.name,
      ready: () => p.ready(),
      work: (prompt, schema, o) => p.work(prompt, schema, opts(o)),
      ask: (prompt, schema, o) => p.ask(prompt, schema, opts(o)),
    };
  }

  async function run(record, signal) {
    const date = record.saturday;
    const provider = bind(record.model, record.modelName);
    const deadline = endOf(date);
    const pending = () => record.items.filter((it) => it.status === 'pending');
    const reviewer = REVIEW_ROUNDS && record.reviewer ? bind(record.reviewer, record.reviewerName) : null;

    const ready = await provider.ready();
    if (!ready.ok) {
      for (const it of pending()) fail(it, `${provider.name}에 연결되어 있지 않아 시작하지 못했습니다. ${ready.reason || ''}`.trim());
      record.note = `${provider.name}에 연결되어 있지 않아 실행하지 못했습니다.`;
      return finish(record, 'finished');
    }

    for (const item of record.items) {
      if (item.status !== 'pending') continue;
      if (signal.aborted) break;
      if (now() >= deadline) {
        for (const it of pending()) fail(it, '월요일 09:00까지 시작하지 못했습니다.');
        record.note = '월요일 09:00이 되어 남은 업무는 시작하지 않았습니다.';
        break;
      }

      item.status = 'running';
      item.startedAt = now().toISOString();
      await writeRecord(record);

      const began = Date.now();
      let result;
      try {
        result = await runOne(date, item, provider, reviewer, signal, Math.min(TIMEOUT, Math.max(60_000, deadline - now())));
      } catch (err) {
        console.error('주말 업무 실행 중 오류:', err);
        result = { status: 'failed', summary: '서버 오류로 처리하지 못했습니다.', reason: '실행기 내부 오류입니다. 서버 로그를 확인해 주세요.' };
      }
      Object.assign(item, result, { seconds: Math.round((Date.now() - began) / 1000), finishedAt: now().toISOString() });
      await writeRecord(record);

      // 끝난 업무는 쌓인 목록에서 뺀다. 덜 끝난 업무는 다음 주에 이어서 할 수 있게 남긴다.
      if (item.status === 'done') await store.complete(item.id).catch(() => {});

      // 계정 문제면 나머지도 똑같이 실패하므로 멈춘다.
      if (item.authFailed) {
        for (const it of pending()) fail(it, `${provider.name} 계정 인증에 실패해 시도하지 않았습니다.`);
        record.note = `${provider.name} 계정 인증에 실패해 나머지 업무는 시도하지 않았습니다.`;
        break;
      }
    }

    if (signal.aborted) {
      record.note = '사람이 실행을 중단했습니다. 다시 시작하면 하던 업무부터 이어서 합니다.';
      return finish(record, 'stopped');
    }
    return finish(record, 'finished');
  }

  function fail(item, reason) {
    Object.assign(item, { status: 'failed', summary: '시작하지 못했습니다.', reason, seconds: 0 });
  }

  async function finish(record, state) {
    record.state = state;
    record.finishedAt = now().toISOString();
    const report = buildReport(record);
    const monday = localDate(endOf(record.saturday));
    await mkdir(reportDir, { recursive: true });
    await writeFile(path.join(reportDir, `${monday}.json`), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    record.report = monday;
    await writeRecord(record);
    // 끝까지 돌았을 때만 알린다. 사람이 중단한 것은 알리지 않는다.
    if (state === 'finished') {
      try { await onReport?.(report); }
      catch (err) { console.error('보고서 알림 예약 또는 절전 실패:', err); }
    }
  }

  // 업무 한 건. 작업 폴더를 차리고, 작업자를 부르고, 남긴 것을 거둔다.
  async function runOne(date, item, provider, reviewer, signal, timeout) {
    const work = path.join(runsDir, date, item.dir);
    const branch = `weekender/${date}/${item.id}`;

    // 이 업무의 작업 디렉토리에, 이 업무만을 위한 브랜치와 작업 사본을 만든다. 정하지 않았으면 저장소 없이 한다.
    const trees = [];
    const notes = [];
    const all = await store.list();
    const task = all.find((it) => it.id === item.id);
    const name = task ? workspaces.resolve(task, all) : '';
    const repo = name && workspaces.pathOf(name);
    if (name && !repo) notes.push(`작업 디렉토리 "${name}"가 서버에 등록되어 있지 않아 쓰지 못했습니다`);
    if (repo) {
      const dir = path.join(work, name);
      await git(repo, ['worktree', 'remove', '--force', dir]); // 끊겼던 실행이 남긴 것 정리. 없으면 실패하고 넘어간다.
      await git(repo, ['worktree', 'prune']);
      await git(repo, ['branch', '-D', branch]);
      const base = await git(repo, ['rev-parse', 'HEAD']);
      const added = base.ok && (await git(repo, ['worktree', 'add', '-b', branch, dir, 'HEAD']));
      if (added?.ok) trees.push({ repo, name, dir, base: base.stdout.trim() });
      else {
        // 만들다 만 작업 사본과 브랜치를 치운다. 원인은 git이 남긴 첫 오류 줄로 알린다.
        await git(repo, ['worktree', 'remove', '--force', dir]);
        await git(repo, ['worktree', 'prune']);
        await git(repo, ['branch', '-D', branch]);
        const why = String((added || base).stderr || '').split(/\r?\n/).find((l) => /error|fatal/i.test(l)) || 'git 저장소인지 확인해 주세요';
        notes.push(`작업 디렉토리 "${name}"의 작업 사본을 만들지 못해 쓰지 못했습니다 (${why.replace(/^(error|fatal):\s*/i, '').slice(0, 160)})`);
      }
    }
    await mkdir(path.join(work, 'output'), { recursive: true });

    const order = await readFile(path.join(planDir, date, `${item.dir}.md`), 'utf8');
    let answer = await provider.work(buildPrompt(order, trees, branch), OUTPUT_SCHEMA, { cwd: work, timeout, signal });

    // 양식을 지키지 않았거나 꼭 있어야 할 항목이 비었으면 보고만 한 번 다시 받는다. 작업은 다시 하지 않는다.
    if (answer.ok && !isComplete(answer.value) && !signal.aborted) {
      const again = await provider.ask(reportAgainPrompt(order), OUTPUT_SCHEMA, { repos: [work], timeout: REVIEW_TIMEOUT, signal });
      if (again.ok && isValid(again.value)) answer = again;
    }

    // 한 일이 있으면 리뷰 모델이 리뷰하고, 지적에 구현 모델이 대응한다.
    let out = answer.ok && isValid(answer.value) ? answer.value : null;
    let review;
    if (out && out.status !== 'failed' && reviewer && !signal.aborted) {
      ({ out, review } = await reviewLoop({ order, out, trees, work, provider, reviewer, signal, timeout }));
    }

    // 답이 어떻든 남긴 것은 거둔다. 시간이 다 됐거나 중단됐어도 하던 데까지는 브랜치에 남는다.
    const branches = [];
    let changedFiles = 0;
    for (const tree of trees) {
      const kept = await collect(tree, branch, item.title);
      if (!kept) continue;
      changedFiles += kept.files.length;
      branches.push(trees.length > 1 ? `${tree.name}: ${branch}` : branch);
      if (kept.note) notes.push(kept.note);
    }
    const outputs = (await listFiles(path.join(work, 'output'))).map((f) => `runs/${date}/${item.dir}/output/${f}`);
    // 실행기가 직접 센 것. 작업자의 말과 따로 적는다.
    const observed = { branch: branches.join(', ') || undefined, changedFiles, outputs, notes };

    if (!answer.ok) {
      const reason = answer.aborted
        ? '사람이 실행을 중단했습니다.'
        : answer.timedOut
          ? `제한 시간(${duration(Math.round(timeout / 1000))}) 안에 끝내지 못했습니다.`
          : answer.message || '작업자가 답하지 못했습니다.';
      return {
        status: 'failed',
        summary: answer.aborted ? '중단되어 끝내지 못했습니다.' : '끝내지 못했습니다.',
        reason,
        carryOver: '다음 주말에 다시 시도합니다.',
        aborted: answer.aborted || undefined,
        authFailed: /401|authenticat|not logged in|invalid.*token|로그인/i.test(answer.message || '') || undefined,
        ...observed,
      };
    }

    if (!out) {
      return {
        status: 'failed',
        summary: '작업자가 정해진 양식으로 보고하지 않았습니다.',
        reason: '다시 보고하게 했지만 양식이 맞지 않아, 결과를 판단할 수 없어 실패로 적습니다. 남긴 파일은 실행기 확인에 있습니다.',
        carryOver: '다음 주말에 다시 시도합니다.',
        ...observed,
      };
    }
    // 리뷰에서 끝내 합의되지 않은 점은 사람에게 묻는다. 그런 업무는 완료로 치지 않는다.
    const disputed = (review?.unresolved || []).map((issue) => ({
      question: `리뷰에서 합의되지 않았습니다: ${issue}`,
      context: `${review.by}의 지적입니다. ${provider.name}의 답: ${review.rounds.flatMap((r) => r.replies).reverse().find((r) => r.issue === issue)?.note || '답하지 않았습니다.'}`,
      options: [`${provider.name} 의견대로`, `${review.by} 의견대로`],
    }));
    // 보안에 걸리는 업무는 리뷰를 거쳐야 한다. 리뷰를 받지 못했으면 사람이 봐야 한다.
    const checks = normalizeChecks(out.checks);
    const family = task ? [task, ...all.filter((it) => it.parent === task.id)] : [];
    const securityRisk = family.some((it) => it.checks?.security === 'applies') || checks.find((c) => c.aspect === 'security').status === 'applies';
    if (securityRisk && out.status !== 'failed' && (!review || review.verdict === 'unavailable')) {
      disputed.push({
        question: '보안에 걸리는 변경인데 리뷰를 받지 못했습니다. 직접 확인해 주시겠습니까?',
        context: review?.note || '리뷰 모델이 정해져 있지 않습니다. 보안에 걸리는 업무는 리뷰를 거쳐야 완료로 칩니다.',
        options: ['확인했고 받아들임', '되돌림'],
      });
    }
    const status = disputed.length && out.status === 'done' ? 'partial' : out.status;
    if (disputed.length && !out.reason.trim()) out.reason = review?.unresolved?.length ? '리뷰에서 합의되지 않은 점이 있습니다.' : '보안에 걸리는 변경인데 리뷰를 받지 못했습니다.';
    if (disputed.length && !out.carryOver.trim()) out.carryOver = '확인이 필요한 내용에 답해 주시면 이어서 합니다.';
    return {
      status,
      review: review && { by: review.by, verdict: review.verdict, summary: review.summary, note: review.note, rounds: review.rounds },
      ...reportText({
        ...out,
        summary: out.summary.trim() || '결과 요약을 적지 않았습니다.',
        reason: status === 'done' ? '' : out.reason.trim() || '이유를 적지 않았습니다.',
        carryOver: status === 'done' ? '' : out.carryOver.trim() || '다음 주말에 다시 시도합니다.',
      }),
      subtasks: out.steps.map((s) => ({ title: oneLine(s.title, LIMIT.line), status: s.status })),
      changes: readableList(out.changes, LIMIT.changes),
      verified: readableList(out.verified, LIMIT.checks),
      unverified: readableList(out.unverified, LIMIT.checks),
      checks: checks.map(({ aspect, status, note }) => ({ aspect, status, note })),
      questions: [...out.questions.slice(0, 5), ...disputed].map((q) => ({
        question: readable(q.question),
        context: readable(q.context),
        options: q.options.map((o) => oneLine(o, 60)).filter(Boolean).slice(0, 4),
      })).filter((q) => q.question),
      ...observed,
    };
  }

  // 리뷰와 대응. 리뷰어는 읽기만 하고, 고치는 것은 작업자만 한다.
  //   → { out: 마지막 작업 보고, review: { by, verdict, summary, note, rounds: [{ issues, replies }], unresolved } }
  //   verdict: approved(승인) | disputed(합의되지 않음) | unavailable(리뷰하지 못함)
  async function reviewLoop({ order, out, trees, work, provider, reviewer, signal, timeout }) {
    const rounds = [];
    const by = reviewer.name;
    const ready = await reviewer.ready();
    if (!ready.ok) return { out, review: { by, verdict: 'unavailable', note: `${by}에 연결되어 있지 않아 리뷰하지 못했습니다.`, rounds } };

    for (let round = 1; ; round += 1) {
      const outputs = await listFiles(path.join(work, 'output'));
      const prompt = reviewPrompt(order, out, await diffOf(trees), outputs, rounds);
      const answer = await reviewer.ask(prompt, REVIEW_SCHEMA, { repos: [work], timeout: REVIEW_TIMEOUT, signal });
      if (!answer.ok || !isValidReview(answer.value)) {
        const why = answer.aborted ? '실행이 중단되어' : answer.timedOut ? '제한 시간 안에 끝나지 않아' : answer.ok ? '정해진 형식으로 답하지 않아' : `오류로(${oneLine(answer.message, 120)})`;
        return { out, review: { by, verdict: 'unavailable', note: `${by}가 ${why} 리뷰하지 못했습니다.`, rounds } };
      }
      const summary = readable(answer.value.summary);
      const issues = answer.value.issues.map((i) => i.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 8);
      if (answer.value.verdict === 'approve' || !issues.length) return { out, review: { by, verdict: 'approved', summary, rounds } };

      const entry = { issues, replies: [] };
      rounds.push(entry);
      if (round >= REVIEW_ROUNDS) return { out, review: { by, verdict: 'disputed', summary, rounds, unresolved: issues } };

      // 주 모델의 대응: 고치거나, 고치지 않는 이유를 댄다.
      const reply = await provider.work(replyPrompt(order, out, issues, by), REPLY_SCHEMA, { cwd: work, timeout, signal });
      const valid = reply.ok && isValid(reply.value) && Array.isArray(reply.value.replies);
      if (!valid) {
        return { out, review: { by, verdict: 'disputed', summary, note: `${provider.name}가 리뷰에 답하지 못했습니다.`, rounds, unresolved: issues } };
      }
      entry.replies = reply.value.replies
        .filter((r) => r && typeof r.issue === 'string' && typeof r.note === 'string')
        .map((r) => ({ issue: r.issue.replace(/\s+/g, ' ').trim(), action: r.action === 'fixed' ? 'fixed' : 'declined', note: readable(r.note) }))
        .slice(0, 8);
      out = mergeReport(out, reply.value);
    }
  }

  // 리뷰어에게 보여 줄 변경 내용. 아직 커밋하지 않은 것까지 모두.
  async function diffOf(trees) {
    const parts = [];
    for (const tree of trees) {
      await git(tree.dir, ['add', '-A']);
      parts.push((await git(tree.dir, ['diff', '--cached', tree.base])).stdout);
    }
    const diff = parts.join('\n').trim();
    return diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n… (너무 길어 여기까지만 보여 줍니다. 나머지는 작업 폴더에서 직접 읽으세요.)` : diff;
  }

  // 작업 사본에 바뀐 것이 있으면 브랜치에 커밋하고 사본을 치운다. 없으면 브랜치도 지운다.
  async function collect(tree, branch, title) {
    await git(tree.dir, ['add', '-A']);
    const staged = (await git(tree.dir, ['diff', '--cached', '--name-only'])).stdout.split('\n').filter(Boolean);
    let note;
    if (staged.length) {
      const commit = await git(tree.dir, [
        '-c', 'user.name=Weekender', '-c', 'user.email=weekender@localhost',
        'commit', '-m', `weekender: ${oneLine(title, 60)}`,
      ]);
      if (!commit.ok) note = `저장소 ${tree.name}에서 커밋하지 못해 작업 폴더에 그대로 두었습니다.`;
    }
    const files = (await git(tree.dir, ['diff', '--name-only', tree.base, 'HEAD'])).stdout.split('\n').filter(Boolean);
    if (!note) await git(tree.repo, ['worktree', 'remove', '--force', tree.dir]);
    if (!files.length && !note) {
      await git(tree.repo, ['branch', '-D', branch]);
      return null;
    }
    return { files: files.length ? files : staged, note };
  }

  // ── 보고서 ──

  function buildReport(record) {
    const items = record.items;
    const count = (s) => items.filter((it) => it.status === s).length;
    const counts = { done: count('done'), partial: count('partial'), failed: items.length - count('done') - count('partial') };
    const needsReview = items.flatMap((it) => (it.questions || []).map((q) => ({ task: it.title, taskId: it.id, ...q })));

    const parts = [`확정한 ${items.length}건 중 ${counts.done}건을 끝냈습니다.`];
    if (counts.partial) parts.push(`${counts.partial}건은 일부만 끝났습니다.`);
    if (counts.failed) parts.push(`${counts.failed}건은 끝내지 못했습니다.`);
    if (needsReview.length) parts.push(`확인이 필요한 내용이 ${needsReview.length}건 있습니다.`);
    if (record.note) parts.push(record.note);

    const sunday = new Date(`${record.saturday}T00:00:00`);
    sunday.setDate(sunday.getDate() + 1);
    const label = (key, name) => (key ? [providers[key]?.name || key, name].filter(Boolean).join(' ') : null);
    return {
      format: REPORT_FORMAT,
      models: { work: label(record.model, record.modelName), review: label(record.reviewer, record.reviewerName) },
      period: { start: record.saturday, end: localDate(sunday) },
      generated: record.finishedAt,
      summary: parts.join(' '),
      note: record.note || undefined, // 실행이 평소와 다르게 끝난 사정 (중단, 마감, 인증 실패)
      counts,
      needsReview,
      tasks: items.map((it) => {
        const ran = FINAL.includes(it.status);
        const status = ran ? it.status : 'failed';
        // 양식 고정: 모든 항목을 항상 같은 순서로 둔다. 비어 있으면 빈 값으로 둔다.
        return clean({
          title: it.title,
          status,
          duration: duration(it.seconds || 0),
          summary: ran ? it.summary : '시작하지 못했습니다.',
          condition: it.condition,
          symptom: it.symptom,
          possibleCause: it.possibleCause,
          subtasks: it.subtasks || [],
          changes: it.changes || [],
          verified: it.verified || [],
          unverified: it.unverified || [],
          checks: normalizeChecks(it.checks).map((c) => ({ aspect: c.aspect, status: c.status, note: c.note })),
          review: it.review || null,
          facts: { branch: it.branch || null, changedFiles: it.changedFiles || 0, outputs: it.outputs || [], notes: it.notes || [] },
          reason: status === 'done' ? undefined : (ran ? it.reason : '실행이 중단되어 시작하지 못했습니다.'),
          carryOver: status === 'done' ? undefined : it.carryOver,
        });
      }),
      carriedOver: items
        .filter((it) => it.status !== 'done')
        .map((it) => ({ title: it.title, reason: it.carryOver || it.reason || '다음 주말에 다시 시도합니다.' })),
    };
  }

  return { status, start, stop, resume, isRunning };
}

// ── 작업자에게 주는 글 ─────────────────────────────────────

function buildPrompt(order, trees, branch) {
  const folders = trees.length
    ? trees.map((t) => `- ${t.name}/ : 작업 디렉토리 "${t.name}"의 작업 사본입니다. 이 업무만을 위한 브랜치 ${branch}가 이미 만들어져 있습니다.`)
    : ['- 이 업무에는 작업 디렉토리가 정해져 있지 않습니다. 코드를 고쳐야 하는 업무라면 고치지 말고, 그래서 하지 못했다고 적습니다.'];
  return [
    writingGuide,
    '당신은 Weekender의 주말 실행기가 부른 작업자입니다. 사람이 없는 주말에 아래 작업 지시서 한 건을 처리합니다.',
    '물어볼 사람이 없습니다. 정해지지 않은 것은 추측으로 메우지 말고 "확인이 필요한 내용"으로 남깁니다.',
    '',
    '<작업 폴더>',
    '지금 있는 폴더가 이 업무만을 위한 작업 폴더입니다. 이 폴더 밖은 읽지도 고치지도 않습니다.',
    '- output/ : 문서·조사 결과물을 파일로 남기는 곳입니다. 결과가 글이라면 여기에 마크다운 파일로 씁니다.',
    ...folders,
    '</작업 폴더>',
    '',
    '<규칙>',
    '- git 커밋, 브랜치 전환, 병합, 푸시를 하지 않습니다. 파일만 고쳐 두면 실행기가 브랜치에 커밋합니다.',
    `- ${COMMIT_RULE}`,
    '- 배포, 운영 환경 접근, 메일·메신저 같은 외부 발송을 하지 않습니다.',
    '- 지시서의 범위를 벗어난 파일은 고치지 않습니다.',
    '- 막히면 무엇을 시도했고 어디서 막혔는지 적고 끝냅니다. 될 때까지 우회하지 않습니다.',
    '- 확인하지 않은 것을 확인했다고 적지 않습니다. 확인하지 못한 것은 못 했다고 적습니다.',
    '</규칙>',
    '',
    '<작업 지시서>',
    order.trim(),
    '</작업 지시서>',
    '',
    '<보고>',
    '작업을 마치면 아래 항목으로 보고합니다. 월요일 아침에 사람이 읽습니다. 한국어로, 짧고 분명하게 씁니다.',
    '각 항목에 필요한 사실만 간결하게 씁니다.',
    '- status: 완료 기준을 모두 채웠으면 done, 일부만 했으면 partial, 하지 못했으면 failed.',
    `- summary: 결과 한 문장. ${LIMIT.summary}자 안.`,
    '- steps: 지시서의 "단계"별 상태. 단계가 없으면 빈 배열.',
    '- reason: partial이나 failed일 때 막힌 이유. done이면 빈 문자열.',
    ...REPORT_GUIDE,
    '- questions: 사람이 정해 줘야 하는 것. 질문, 그렇게 묻게 된 사정, 고를 수 있는 답(2~4개). 없으면 빈 배열.',
    '- carryOver: 덜 끝났다면 무엇이 있으면 이어서 할 수 있는지. done이면 빈 문자열.',
    '</보고>',
  ].join('\n');
}

// 리뷰어(보조 모델)에게 주는 글. 지난 차례의 지적과 답이 있으면 함께 준다.
function reviewPrompt(order, out, diff, outputs, rounds) {
  const history = rounds.flatMap((r, i) => [
    `[${i + 1}차 리뷰의 지적과 작업자의 답]`,
    ...r.issues.map((issue) => {
      const reply = r.replies.find((x) => x.issue === issue);
      return `- ${issue}\n  → ${reply ? `${reply.action === 'fixed' ? '고쳤다고 답함' : '고치지 않겠다고 답함'}: ${reply.note}` : '답 없음'}`;
    }),
  ]);
  return [
    writingGuide,
    '당신은 Weekender 주말 작업의 리뷰어입니다. 다른 AI 작업자가 아래 작업 지시서를 처리했습니다. 그 결과를 검토합니다.',
    '지금 있는 폴더가 작업 폴더입니다. 읽기만 합니다. 어떤 파일도 고치지 않습니다.',
    '',
    '볼 것:',
    '- 지시서의 목표와 완료 기준을 실제로 채웠는가. 작업자의 보고가 실제 결과와 맞는가.',
    '- 틀린 곳, 빠뜨린 곳, 지시서의 범위나 금지 사항을 어긴 곳이 있는가.',
    '- 아래 관점에서 문제가 없는가. 작업자가 "해당 없음"이라고 한 관점이 실제로도 그런가.',
    ...ASPECTS.map((a) => `  · ${a.name}: ${a.look}`),
    '- 취향이나 사소한 표현은 지적하지 않습니다. 고치지 않으면 결과가 틀리거나 쓸 수 없는 것만 지적합니다.',
    '- 변경은 이 리뷰가 끝난 뒤 실행기가 브랜치에 커밋합니다. 아직 커밋되지 않았거나 스테이징만 된 상태는 지적하지 않습니다.',
    '- 지난 리뷰가 있으면, 작업자가 고쳤다는 것이 실제로 고쳐졌는지, 고치지 않겠다는 이유가 타당한지 봅니다. 타당하면 그 지적은 거둡니다.',
    '',
    '<작업 지시서>',
    order.trim(),
    '</작업 지시서>',
    '',
    '<리뷰 대상>',
    `작업자의 보고: ${out.status} — ${out.summary}`,
    ...investigation(out),
    `바꿨다고 한 것: ${out.changes.join(' / ') || '없음'}`,
    `확인했다고 한 것: ${out.verified.join(' / ') || '없음'}`,
    `확인하지 못했다고 한 것: ${out.unverified.join(' / ') || '없음'}`,
    `관점별 점검 보고: ${normalizeChecks(out.checks).map((c) => `${c.aspect}=${c.status}`).join(', ')}`,
    `결과물 파일(output/ 아래): ${outputs.join(', ') || '없음'}`,
    '코드 변경 내용:',
    diff || '(코드 변경 없음)',
    '</리뷰 대상>',
    ...(history.length ? ['', '<지난 리뷰>', ...history, '</지난 리뷰>'] : []),
    '',
    '<답하는 형식>',
    '- verdict: 이대로 받아도 되면 approve, 고쳐야 할 것이 남았으면 changes.',
    '- summary: 판단 한 줄.',
    '- issues: 고쳐야 할 것. 한 줄에 하나, 어디가 왜 문제인지 구체적으로. approve면 빈 배열.',
    '한국어로 씁니다.',
    '</답하는 형식>',
  ].join('\n');
}

// 작업자(주 모델)에게 리뷰 지적을 돌려주는 글.
function replyPrompt(order, out, issues, reviewerName) {
  return [
    writingGuide,
    `당신은 Weekender의 주말 작업자입니다. 방금 아래 작업 지시서를 처리했고, 리뷰어(${reviewerName})가 결과를 검토해 지적을 남겼습니다.`,
    '지금 있는 폴더가 그 작업 폴더이며, 당신이 한 작업이 그대로 있습니다. 규칙은 처음과 같습니다: 이 폴더 안에서만 일하고, git 커밋·푸시와 외부 발송을 하지 않습니다.',
    '',
    '지적마다 둘 중 하나를 합니다.',
    '- 맞는 지적이면 고칩니다 (fixed).',
    '- 틀렸거나 지시서의 범위를 벗어난 지적이면 고치지 않고 이유를 댑니다 (declined). 리뷰어의 말이라고 무조건 따르지 않습니다.',
    '',
    '<작업 지시서>',
    order.trim(),
    '</작업 지시서>',
    '',
    '<당신의 지난 보고>',
    `${out.status} — ${out.summary}`,
    ...investigation(out),
    `단계: ${(out.steps || []).map((s) => `${s.title}(${s.status})`).join(' / ') || '없음'}`,
    `바꾼 것: ${out.changes.join(' / ') || '없음'}`,
    `확인한 것: ${out.verified.join(' / ') || '없음'}`,
    '</당신의 지난 보고>',
    '',
    '<리뷰 지적>',
    ...issues.map((issue) => `- ${issue}`),
    '</리뷰 지적>',
    '',
    '<보고>',
    '대응을 마친 뒤의 상태로 처음과 같은 항목을 다시 보고합니다. 리뷰 대응만이 아니라 이 업무 전체의 결과입니다.',
    '- 지난 보고의 단계(steps)와 바꾼 것(changes)을 그대로 이어서 적고, 이번에 더 고친 것이 있으면 덧붙입니다. 리뷰 대응 자체를 단계로 적지 않습니다.',
    '- status, summary, steps, reason, questions, carryOver: 처음과 같은 뜻입니다.',
    `- ${COMMIT_RULE}`,
    ...REPORT_GUIDE,
    '거기에 replies를 더합니다: 지적마다 issue(지적 원문 그대로), action(fixed 또는 declined), note(무엇을 고쳤는지 또는 고치지 않는 이유) 한 줄.',
    '</보고>',
  ].join('\n');
}

const COMMIT_RULE = "커밋은 이 업무가 끝난 뒤(리뷰까지 마친 뒤) 실행기가 이 업무의 브랜치에 대신 합니다. 지시서에 \"작업 브랜치에 커밋한다\" 같은 말이 있어도 그 일은 실행기 몫이므로, 커밋하지 않은 것을 못 한 일이나 질문으로 적지 않습니다.";

// 리뷰에 대응한 뒤의 보고. 모델이 처음 작업의 단계나 바꾼 것을 빠뜨려도 잃지 않도록 지난 보고와 합친다.
function mergeReport(before, after) {
  const union = (a = [], b = []) => [...new Set([...a, ...b].map((x) => String(x).trim()).filter(Boolean))];
  return {
    ...after,
    steps: after.steps?.length ? after.steps : before.steps,
    changes: union(before.changes, after.changes),
    verified: union(before.verified, after.verified),
  };
}

// 보고 항목 가운데 양식이 정해진 것들의 설명. 처음 보고, 리뷰 대응 뒤 보고, 다시 보고에 똑같이 쓴다.
function investigation(out) {
  return [out.condition && '발생 조건: ' + out.condition, out.symptom && '증상: ' + out.symptom,
    out.possibleCause && '추정 원인: ' + out.possibleCause].filter(Boolean);
}

const REPORT_GUIDE = [
  '- 조사한 문제는 condition(발생 조건과 수치), symptom(관찰한 증상), possibleCause(근거가 있는 추정 원인)로 분리합니다. 해당하지 않거나 근거가 없으면 빈 문자열로 둡니다. 확정한 원인은 verified에 근거와 함께 씁니다.',
  '- summary는 작업 결과, reason은 막힌 이유, carryOver는 이어서 하려면 필요한 정보나 행동만 씁니다. 같은 설명을 반복하지 않습니다.',
  `- changes: 바꾸거나 만든 것. "파일 또는 대상 — 무엇을" 형식으로 한 줄에 하나, 많아도 ${LIMIT.changes}줄. 없으면 빈 배열.`,
  `- verified: 실제로 확인한 것. "무엇을 — 어떻게" 형식으로 한 줄에 하나, 많아도 ${LIMIT.checks}줄. 없으면 빈 배열.`,
  '- unverified: 확인하지 못한 것과 그 이유. 한 줄에 하나. 없으면 빈 배열. 확인하지 않은 것을 verified에 적지 않습니다.',
  '- checks: 이번에 한 작업을 아래 관점에서 점검한 결과. 모든 관점을 적습니다. rule은 빈 문자열로 둡니다.',
  ...aspectGuide().map((line) => `  ${line}`),
];

// 꼭 있어야 하는 항목이 찼는가.
function isComplete(v) {
  return isValid(v) && v.summary.trim() && (v.status === 'done' || v.reason.trim()) &&
    ASPECTS.every((a) => v.checks.some((c) => c && c.aspect === a.key && c.status in CHECK_STATUS));
}

function reportAgainPrompt(order) {
  return [
    writingGuide,
    '당신은 Weekender의 주말 작업자입니다. 방금 아래 작업 지시서를 처리했지만, 보고가 정해진 양식에 맞지 않았습니다.',
    '지금 있는 폴더가 그 작업 폴더이며, 당신이 한 작업이 그대로 있습니다. 더 작업하지 말고, 읽기만 해서 보고를 다시 씁니다.',
    '',
    '<작업 지시서>',
    order.trim(),
    '</작업 지시서>',
    '',
    '<다시 보고>',
    '모든 항목을 빠짐없이 채웁니다.',
    '- status: 완료 기준을 모두 채웠으면 done, 일부만 했으면 partial, 하지 못했으면 failed.',
    `- summary: 결과 한 문장. ${LIMIT.summary}자 안. 비워 두지 않습니다.`,
    '- steps: 지시서의 "단계"별 상태. 단계가 없으면 빈 배열.',
    '- reason: partial이나 failed일 때 막힌 이유. 비워 두지 않습니다. done이면 빈 문자열.',
    ...REPORT_GUIDE,
    '- questions: 사람이 정해 줘야 하는 것. 없으면 빈 배열.',
    '- carryOver: 덜 끝났다면 무엇이 있으면 이어서 할 수 있는지. done이면 빈 문자열.',
    '</다시 보고>',
  ].join('\n');
}

function isValidReview(v) {
  return v && typeof v === 'object' && ['approve', 'changes'].includes(v.verdict) && typeof v.summary === 'string' &&
    Array.isArray(v.issues) && v.issues.every((i) => typeof i === 'string');
}

function isValid(v) {
  const str = (x) => typeof x === 'string';
  return (
    v && typeof v === 'object' &&
    FINAL.includes(v.status) && str(v.summary) && str(v.reason) && str(v.carryOver) &&
    Array.isArray(v.verified) && v.verified.every(str) && Array.isArray(v.unverified) && v.unverified.every(str) &&
    Array.isArray(v.checks) &&
    Array.isArray(v.steps) && v.steps.every((s) => s && str(s.title) && FINAL.includes(s.status)) &&
    Array.isArray(v.changes) && v.changes.every(str) &&
    Array.isArray(v.questions) && v.questions.every((q) => q && str(q.question) && str(q.context) && Array.isArray(q.options) && q.options.every(str))
  );
}

// ── 도우미 ─────────────────────────────────────────────────

// Windows는 경로가 260자를 넘는 파일을 기본으로 만들지 못한다. 작업 사본은 데이터 폴더 깊이 만들어지므로
// 저장소에 경로가 긴 파일이 있으면 작업 사본 만들기가 실패한다. 이 실행에서만 긴 경로를 허용한다 (사용자의 git 설정은 바꾸지 않는다).
const GIT_PREFIX = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];

function git(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', [...GIT_PREFIX, '-C', cwd, ...args], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function listFiles(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) files.push(...(await listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`)));
    else files.push(`${prefix}${entry.name}`);
  }
  return files;
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// 그 주말이 끝나는 때: 월요일 09:00.
function endOf(saturday) {
  const end = new Date(`${saturday}T00:00:00`);
  end.setDate(end.getDate() + 2);
  end.setHours(END_HOUR, 0, 0, 0);
  return end;
}

function duration(seconds) {
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}분`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${minutes / 60}시간`;
}

function clean(object) {
  return Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

// 한 줄로 만들고, 길면 말줄임표를 붙여 자른다.
function oneLine(text, max) {
  const line = String(text || '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function localDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
