// Weekender 서버. 외부 의존성 없이 Node 기본 모듈만 쓴다.
//
// 환경 변수
//   PORT              기본 4870
//   HOST              기본 127.0.0.1 (테스트 서버에서는 0.0.0.0)
//   WEEKENDER_DATA    데이터 폴더. 기본 ./data
//   WEEKENDER_ENV     설정 파일. 기본 ./config/local.env (있으면 환경 변수로 읽는다)
//   WEEKENDER_APP     1이면 설치형으로 띄운 것. 절전 방지의 기본값이 켬이 된다
//   WEEKENDER_EMPLOYEES  가입할 수 있는 임직원 이메일 목록 파일. 기본 ./config/employees.txt
//
// 로그인(auth.js)을 해야 API를 쓸 수 있다.

import './env.js'; // config/local.env를 환경 변수로 읽는다. 맨 먼저 불러야 한다.
import http from 'node:http';
import path from 'node:path';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore, NotFoundError, InvalidError } from './store.js';
import { createClaude, ClaudeInputError } from './claude.js';
import { createEnricher } from './enrich.js';
import { createGpt, GptInputError } from './gpt.js';
import { createSettings, SettingsError } from './settings.js';
import { createAuth, AuthError } from './auth.js';
import { createBriefing, BriefingError } from './briefing.js';
import { createRunner, RunnerError } from './runner.js';
import { createWorkspaces, WorkspaceError, NO_DIR } from './workspaces.js';
import { createMailer, MailError } from './mail.js';
import { createAwake } from './awake.js';
import { canPick, pickFolder } from './pick.js';
import { sleepAfterWork } from './auto-sleep.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4870);
const HOST = process.env.HOST || '127.0.0.1';
const dataDir = path.resolve(process.env.WEEKENDER_DATA || path.join(root, 'data'));
const webDir = path.join(root, 'web');

// 새벽 보강을 시작할 시(0~23). "off"면 자동 실행을 끈다.
const ENRICH_HOUR = parseHour('WEEKENDER_ENRICH_HOUR', 1);
// 금요일에 브리핑을 만들 시(0~23). "off"면 자동으로 만들지 않는다.
const BRIEFING_HOUR = parseHour('WEEKENDER_BRIEFING_HOUR', 15);
const RUN_HOUR = parseHour('WEEKENDER_RUN_HOUR', 9);

function parseHour(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  if (value.toLowerCase() === 'off') return null;
  const hour = Number(value);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    console.error(`${name}는 0~23 사이의 정수이거나 off여야 합니다.`);
    process.exit(1);
  }
  return hour;
}

const auth = createAuth({
  dataDir,
  employeesFile: path.resolve(process.env.WEEKENDER_EMPLOYEES || path.join(root, 'config', 'employees.txt')),
});
const store = createStore(dataDir);
await store.init();
const claude = createClaude(dataDir);
const gpt = createGpt(dataDir);
const settings = await createSettings(dataDir);
const workspaces = await createWorkspaces(dataDir);
// 설치형: 내 PC에서만 열리는 프로그램이라 로그인 없이 쓴다. 대신 요청이 이 화면에서 온 것인지 확인한다.
const APP = process.env.WEEKENDER_APP === '1';
const mailer = await createMailer({ dataDir, recipients: () => auth.emails(), single: APP });
const awake = await createAwake({ dataDir });

// 알림 메일에는 건수만 넣는다. 업무 제목과 내용은 로그인한 화면에서 본다.
async function notifyBriefing() {
  const b = await briefing.view();
  const items = b.items || [];
  const picked = (b.selected || []).length;
  if (picked === 0) return;
  await mailer.notify('briefing', { total: items.length, picked });
}
async function notifyReport(report) {
  const monday = new Date(`${report.period.start}T09:00:00`);
  monday.setDate(monday.getDate() + 2);
  if (monday <= new Date()) monday.setDate(monday.getDate() + 1);
  const counts = { total: report.tasks.length, done: report.counts.done, partial: report.counts.partial, failed: report.counts.failed, review: report.needsReview.length };
  if (APP) await mailer.schedule('report', counts, monday.toISOString(), `report:${report.period.start}`);
  else await mailer.notify('report', counts);
  queueSleep();
}

function queueSleep() {
  setTimeout(() => sleepAfterWork(awake).catch((err) => console.error('자동 절전 실패:', err)), 3000).unref();
}

async function notifyEnrich(record) {
  const due = new Date(record.finishedAt);
  due.setDate(due.getDate() + 1);
  due.setHours(9, 0, 0, 0);
  await mailer.schedule('enrich', { done: record.items.filter((it) => it.ok).length }, due.toISOString(), `enrich:${record.startedAt}`);
  queueSleep();
}

const enricher = createEnricher({ store, providers: { claude, gpt }, settings, workspaces, dataDir, onFinished: notifyEnrich });
const briefing = createBriefing({
  store, providers: { claude, gpt }, settings, workspaces, dataDir,
  onReady: () => notifyBriefing().catch((err) => console.error('브리핑 알림 중 오류:', err)),
});
const runner = createRunner({ store, providers: { claude, gpt }, settings, briefing, workspaces, dataDir, onReport: notifyReport });

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/report.js': ['report.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/sample-reports.json': ['sample-reports.json', 'application/json; charset=utf-8'],
};

// 설치형에는 로그인이 없으므로, 다른 웹사이트가 브라우저를 통해 몰래 부르는 요청을 여기서 막는다.
// 주소가 이 PC 자신(localhost)이어야 하고, 브라우저가 알려 주는 출처가 이 화면이어야 한다.
function fromThisScreen(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(host)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && !['same-origin', 'none'].includes(site)) return false;
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    if (APP && !fromThisScreen(req)) return sendJson(res, 403, { error: '이 PC의 Weekender 화면에서만 쓸 수 있습니다.' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      const body = await readFile(path.join(webDir, file));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(body);
    } else {
      sendJson(res, 404, { error: '없는 주소입니다.' });
    }
  } catch (err) {
    if (err instanceof NotFoundError) return sendJson(res, 404, { error: err.message });
    if (err instanceof InvalidError) return sendJson(res, 400, { error: err.message });
    if (err instanceof ClaudeInputError) return sendJson(res, 400, { error: err.message });
    if (err instanceof GptInputError) return sendJson(res, 400, { error: err.message });
    if (err instanceof SettingsError || err instanceof WorkspaceError || err instanceof MailError) return sendJson(res, 400, { error: err.message });
    if (err instanceof AuthError) return sendJson(res, err.status, { error: err.message });
    if (err instanceof BriefingError || err instanceof RunnerError) return sendJson(res, err.status, { error: err.message });
    console.error(err);
    sendJson(res, 500, { error: '서버 오류가 발생했습니다.' });
  }
});

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'inbox', id?] 또는 ['api', 'reports']
  const user = APP ? { email: mailer.status().to || '', local: true } : await auth.userOf(req);

  // 가입, 로그인, 로그아웃, 내 정보. 이 주소들만 로그인 없이 부를 수 있다.
  if (parts[1] === 'auth' && parts.length === 3) {
    const action = parts[2];
    if (APP && action !== 'me') return sendJson(res, 404, { error: '없는 주소입니다.' });
    if (action === 'me' && req.method === 'GET') {
      return user ? sendJson(res, 200, { user }) : sendJson(res, 401, { error: '로그인이 필요합니다.' });
    }
    if ((action === 'signup' || action === 'login') && req.method === 'POST') {
      const body = await readJson(req);
      const session = await auth[action](body.email, body.password, body.remember === true);
      return sendJson(res, action === 'signup' ? 201 : 200, { user: { email: session.email } }, { 'Set-Cookie': session.cookie });
    }
    if (action === 'logout' && req.method === 'POST') {
      const { cookie } = await auth.logout(req);
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  if (!user) return sendJson(res, 401, { error: '로그인이 필요합니다.' });

  if (parts[1] === 'reports' && parts.length === 2 && req.method === 'GET') {
    // upcoming: 아직 보고서가 없는 이번 주말. 화면이 그 자리를 미리 보여 준다.
    const start = briefing.weekend().date;
    const plus = (days) => {
      const d = new Date(`${start}T00:00:00`);
      d.setDate(d.getDate() + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    return sendJson(res, 200, { reports: await recentReports(), upcoming: { start, end: plus(1), due: plus(2), hour: 9 } });
  }

  if (parts[1] === 'reports' && parts.length === 4 && parts[3] === 'answers' && req.method === 'POST') {
    return sendJson(res, 201, await answerReport(parts[2], await readJson(req)));
  }

  // Claude 연동: 상태 확인, 토큰 저장·삭제, 실제 호출 시험
  if (parts[1] === 'claude') {
    const action = parts[2];
    if (parts.length === 2 && req.method === 'GET') {
      return sendJson(res, 200, { claude: await claude.status() });
    }
    if (parts.length === 3 && action === 'token' && req.method === 'POST') {
      const body = await readJson(req);
      await claude.saveToken(body.token);
      return sendJson(res, 200, { claude: await claude.status() });
    }
    if (parts.length === 3 && action === 'token' && req.method === 'DELETE') {
      await claude.removeToken();
      return sendJson(res, 200, { claude: await claude.status() });
    }
    if (parts.length === 3 && action === 'test' && req.method === 'POST') {
      await claude.test();
      return sendJson(res, 200, { claude: await claude.status() });
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  // GPT 연동: 상태 확인, API 키 저장·삭제, 실제 호출 시험. 주소 모양은 Claude 연동과 같다.
  if (parts[1] === 'gpt') {
    const action = parts[2];
    if (parts.length === 2 && req.method === 'GET') {
      return sendJson(res, 200, { gpt: await gpt.status() });
    }
    if (parts.length === 3 && action === 'token' && req.method === 'POST') {
      const body = await readJson(req);
      await gpt.saveKey(body.token);
      return sendJson(res, 200, { gpt: await gpt.status() });
    }
    if (parts.length === 3 && action === 'token' && req.method === 'DELETE') {
      await gpt.removeKey();
      return sendJson(res, 200, { gpt: await gpt.status() });
    }
    if (parts.length === 3 && action === 'test' && req.method === 'POST') {
      await gpt.test();
      return sendJson(res, 200, { gpt: await gpt.status() });
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  // 모델 설정: 주 모델(필수)과 보조 모델(선택)
  if (parts[1] === 'models' && parts.length === 2) {
    if (req.method === 'GET') return sendJson(res, 200, { models: settings.get() });
    if (req.method === 'PUT') return sendJson(res, 200, { models: await settings.set(await readJson(req)) });
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }
  // 역할 하나의 설정으로 실제 호출이 되는지 시험한다. 저장된 값이 아니라 보낸 값으로 시험한다.
  if (parts[1] === 'models' && parts[2] === 'test' && parts.length === 3 && req.method === 'POST') {
    const body = await readJson(req);
    const provider = { claude, gpt }[body.provider];
    if (!provider) throw new SettingsError('모델을 선택해야 합니다.');
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]{0,79}$/.test(model)) throw new SettingsError('모델 이름이 올바르지 않습니다.');
    return sendJson(res, 200, { test: await provider.test({ model }) });
  }

  // 알림 메일: 상태 보기, 켜고 끄기, 시험 메일
  // 절전 방지
  if (parts[1] === 'awake' && parts.length === 2) {
    if (req.method === 'GET') return sendJson(res, 200, { awake: awake.status() });
    if (req.method === 'PUT') return sendJson(res, 200, { awake: await awake.set(await readJson(req)) });
  }
  if (parts[1] === 'mail' && parts.length === 2) {
    if (req.method === 'GET') return sendJson(res, 200, { mail: mailer.status() });
    if (req.method === 'PUT') return sendJson(res, 200, { mail: await mailer.set(await readJson(req)) });
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }
  // 시험 메일은 지금 로그인한 사람에게만 보낸다.
  if (parts[1] === 'mail' && parts[2] === 'test' && parts.length === 3 && req.method === 'POST') {
    return sendJson(res, 200, { mail: await mailer.test(user.email) });
  }

  // 금요 브리핑: 보기, 만들기, 확정, 확정 취소
  if (parts[1] === 'briefing') {
    const withHour = async () => ({ briefing: { ...(await briefing.view()), hour: BRIEFING_HOUR } });
    if (parts.length === 2 && req.method === 'GET') return sendJson(res, 200, await withHour());
    if (parts.length === 3 && req.method === 'POST') {
      // 실행을 시작한 계획은 바꾸지 못한다. (토요일 전에 손으로 실행을 시작한 경우도 막는다.)
      const run = await runner.status();
      if (run.state !== 'none' && run.saturday === briefing.weekend().date) {
        throw new BriefingError(409, '이미 실행을 시작한 계획은 바꿀 수 없습니다.');
      }
      if (parts[2] === 'generate') {
        briefing.start('manual'); // 이미 만드는 중이면 그대로 둔다.
        return sendJson(res, 202, await withHour());
      }
      if (parts[2] === 'confirm') {
        await briefing.confirm((await readJson(req)).selected);
        return sendJson(res, 200, await withHour());
      }
      if (parts[2] === 'unconfirm') {
        await briefing.unconfirm();
        return sendJson(res, 200, await withHour());
      }
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  // 작업 디렉토리 목록
  //   GET /api/workspaces, POST /api/workspaces { path }, DELETE /api/workspaces/<이름>, PUT /api/workspaces/default { name }
  if (parts[1] === 'workspaces') {
    // canPick: 이 PC에 폴더 선택 창을 띄울 수 있는가 (설치형, Windows)
    const view = () => ({ workspaces: workspaces.list(), defaultDir: workspaces.defaultDir(), canPick: APP && canPick });
    // 폴더 선택 창으로 골라 등록한다. 취소하면 아무것도 바꾸지 않는다.
    if (parts[2] === 'pick' && parts.length === 3 && req.method === 'POST') {
      if (!APP || !canPick) return sendJson(res, 404, { error: '없는 주소입니다.' });
      const dir = await pickFolder();
      if (dir) await workspaces.add(dir);
      return sendJson(res, 200, { ...view(), picked: Boolean(dir) });
    }
    if (parts.length === 2 && req.method === 'GET') return sendJson(res, 200, view());
    if (parts.length === 2 && req.method === 'POST') {
      await workspaces.add((await readJson(req)).path);
      return sendJson(res, 201, view());
    }
    if (parts.length === 3 && parts[2] === 'default' && req.method === 'PUT') {
      await workspaces.setDefault((await readJson(req)).name || null);
      return sendJson(res, 200, view());
    }
    if (parts.length === 3 && req.method === 'DELETE') {
      await workspaces.remove(decodeURIComponent(parts[2]));
      return sendJson(res, 200, view());
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  // 주말 실행: 상태 보기, 지금 시작, 중단
  if (parts[1] === 'run') {
    const withHour = (run) => ({ run: { ...run, hour: RUN_HOUR } });
    if (parts.length === 2 && req.method === 'GET') return sendJson(res, 200, withHour(await runner.status()));
    if (parts.length === 3 && req.method === 'POST') {
      if (parts[2] === 'start') return sendJson(res, 202, withHour(await runner.start('manual')));
      if (parts[2] === 'stop') return sendJson(res, 200, withHour(await runner.stop()));
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  // 새벽 보강: 상태 보기, 지금 실행
  if (parts[1] === 'enrich') {
    if (parts.length === 2 && req.method === 'GET') {
      return sendJson(res, 200, { enrich: { ...(await enricher.status()), hour: ENRICH_HOUR } });
    }
    if (parts.length === 3 && parts[2] === 'run' && req.method === 'POST') {
      enricher.start('manual'); // 이미 도는 중이면 그대로 둔다.
      return sendJson(res, 202, { enrich: { ...(await enricher.status()), hour: ENRICH_HOUR } });
    }
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }

  if (parts[1] !== 'inbox' || parts.length > 3) {
    return sendJson(res, 404, { error: '없는 주소입니다.' });
  }
  const id = parts[2];

  if (!id && req.method === 'GET') return sendJson(res, 200, { items: await store.list() });
  if (!id && req.method === 'POST') {
    const body = await readJson(req);
    return sendJson(res, 201, { item: await store.add(body.text, body.parent) });
  }
  if (id && req.method === 'PUT') {
    const body = await readJson(req);
    if (typeof body.dir === 'string' && body.dir && body.dir !== NO_DIR && !workspaces.pathOf(body.dir)) throw new InvalidError('등록되지 않은 작업 디렉토리입니다.');
    return sendJson(res, 200, { item: await store.update(id, body) });
  }
  if (id && req.method === 'DELETE') {
    return sendJson(res, 200, { ok: true, ...(await store.remove(id)) });
  }
  sendJson(res, 405, { error: '지원하지 않는 요청입니다.' });
}

// 최근 보고서 5주치, 최신이 먼저. 주말 실행이 data/report/<월요일 날짜>.json으로 써 둔다.
// 그보다 오래된 파일은 지우지 않고 화면에만 내보내지 않는다.
const REPORT_WEEKS = 5;

async function recentReports() {
  const dir = path.join(dataDir, 'report');
  let names;
  try {
    names = (await readdir(dir)).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const recent = names.slice(-REPORT_WEEKS).reverse();
  return Promise.all(recent.map(async (n) => ({ ...JSON.parse(await readFile(path.join(dir, n), 'utf8')), id: n.slice(0, 10) })));
}

// "확인이 필요한 내용"에 답한다. 고른 답은 Work에 업무로 등록되어 다음 보강과 주말 작업으로 이어진다.
// 원래 업무가 Work에 남아 있으면 그 하위 업무로, 없으면 새 업무로 등록한다.
async function answerReport(id, body) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(id)) throw new NotFoundError('없는 보고서입니다.');
  const file = path.join(dataDir, 'report', `${id}.json`);
  let report;
  try {
    report = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') throw new NotFoundError('없는 보고서입니다.');
    throw err;
  }
  const question = (report.needsReview || [])[body?.index];
  if (!question) throw new InvalidError('없는 질문입니다.');
  if (question.answer) throw new InvalidError('이미 답한 질문입니다.');
  if (typeof body.option !== 'string' || !question.options.includes(body.option)) throw new InvalidError('고를 수 없는 답입니다.');

  const all = await store.list();
  const parent = all.find((it) => !it.parent && (question.taskId ? it.id === question.taskId : it.text.split('\n')[0] === question.task));
  const text = `${question.question} → ${body.option}`.replace(/\s+/g, ' ').slice(0, 300);
  const item = parent ? await store.add(text, parent.id) : await store.add(`${question.task}: ${text}`);
  const detail = [`지난 주말 작업 보고서(${id})의 "확인이 필요한 내용"에 답한 것입니다.`, `업무: ${question.task}`, `질문: ${question.question}`, question.context ? `사정: ${question.context}` : '', `답: ${body.option}`].filter(Boolean).join('\n');
  await store.update(item.id, { detail });

  Object.assign(question, { answer: body.option, answeredAt: new Date().toISOString(), workId: item.id });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { report: { ...report, id }, item };
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new InvalidError('요청이 너무 큽니다.');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (parsed === null || typeof parsed !== 'object') throw new Error();
    return parsed;
  } catch {
    throw new InvalidError('요청 형식이 올바르지 않습니다.');
  }
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

// ── 스케줄 ─────────────────────────────────────────────────
// 모두 서버 현지 시각 기준이다. 시각은 환경 변수로 바꾸고, "off"로 두면 자동 실행을 끈다
// (화면의 "지금 실행", "브리핑 만들기"는 계속 쓸 수 있다).
// 타이머는 unref해서 서버 종료를 막지 않게 한다.

// 새벽 보강: 매일 03:00 (WEEKENDER_ENRICH_HOUR).
function scheduleEnrich() {
  if (ENRICH_HOUR === null) return;
  const now = new Date();
  const next = new Date(now);
  next.setHours(ENRICH_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  setTimeout(() => {
    // 서버를 같이 쓰므로 주말 작업이 도는 동안에는 보강을 건너뛴다.
    if (!runner.isRunning()) enricher.start('nightly');
    scheduleEnrich();
  }, next - now).unref();
}

// 그 요일(0 일 … 6 토)의 그 시가 다음에 오는 때.
function nextWeekly(day, hour) {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  next.setDate(now.getDate() + ((day - now.getDay() + 7) % 7));
  if (next <= now) next.setDate(next.getDate() + 7);
  return next - now;
}

// 금요 브리핑: 매주 금요일 15:00 (WEEKENDER_BRIEFING_HOUR).
function scheduleBriefing() {
  if (BRIEFING_HOUR === null) return;
  setTimeout(() => {
    try {
      briefing.start('friday');
    } catch (err) {
      console.error('금요 브리핑을 시작하지 못했습니다:', err.message);
    }
    scheduleBriefing();
  }, nextWeekly(5, BRIEFING_HOUR)).unref();
}

// 주말 실행: 매주 토요일 09:00 (WEEKENDER_RUN_HOUR). 확정된 계획이 없으면 아무것도 하지 않는다.
function scheduleRun() {
  if (RUN_HOUR === null) return;
  setTimeout(() => {
    runner.start('saturday').catch((err) => console.log('주말 실행을 시작하지 않았습니다:', err.message));
    scheduleRun();
  }, nextWeekly(6, RUN_HOUR)).unref();
}

scheduleEnrich();
scheduleBriefing();
scheduleRun();

// 서버가 꺼져 끊긴 주말 실행이 있으면 이어서 한다.
if (RUN_HOUR !== null) {
  runner.resume().then((resumed) => resumed && console.log('끊겼던 주말 실행을 이어서 합니다.'))
    .catch((err) => console.error('주말 실행을 이어 가지 못했습니다:', err.message));
}

server.listen(PORT, HOST, () => {
  console.log(`Weekender 서버: http://${HOST}:${PORT}  (데이터: ${dataDir})`);
});
