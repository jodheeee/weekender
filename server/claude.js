// Claude 연동. 새벽 보강과 주말 작업은 서버에서 Claude Code CLI를 화면 없이 실행한다.
// 이 모듈은 그 실행이 가능한 상태인지 확인하고, 계정을 연결하는 일을 맡는다.
//
// 계정을 연결하는 방법은 두 가지다.
//   A. 토큰 저장: 내 PC에서 `claude setup-token`으로 만든 토큰을 화면에 붙여넣는다.
//      서버는 data/secrets/ 아래에 저장해 두고 CLI를 실행할 때 환경 변수로 넘긴다.
//   B. 서버에서 직접 로그인: 서버에 접속해 `claude auth login`을 실행한다.
//      이 경우 서버는 저장하는 것이 없고 CLI가 알려 주는 상태만 읽는다.
//
// 토큰은 어떤 API 응답에도, 로그에도 내보내지 않는다.

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CLI = process.env.WEEKENDER_CLAUDE_BIN || 'claude';
// 시험용: CLI 앞에 붙일 인자(JSON 배열). 대역 스크립트를 `node stub.js`처럼 실행할 때 쓴다.
const CLI_PREFIX_ARGS = JSON.parse(process.env.WEEKENDER_CLAUDE_BIN_ARGS || '[]');

// 토큰 종류에 따라 CLI에 넘기는 환경 변수가 다르다.
const TOKEN_KINDS = [
  { kind: 'subscription', label: '구독 계정 토큰', prefix: 'sk-ant-oat', env: 'CLAUDE_CODE_OAUTH_TOKEN' },
  { kind: 'api-key', label: 'API 키', prefix: 'sk-ant-api', env: 'ANTHROPIC_API_KEY' },
];
const TOKEN_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,400}$/;

// 주말 실행에서 허용할 셸 명령. 쉼표로 나눈다. 예: Bash(npm test:*),Bash(npm run lint:*)
const RUN_ALLOW = (process.env.WEEKENDER_RUN_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean);

export class ClaudeInputError extends Error {}

export function createClaude(dataDir) {
  const secretsDir = path.join(dataDir, 'secrets');
  const tokenFile = path.join(secretsDir, 'claude-token');
  let lastTest = null; // 마지막 호출 시험 결과. 서버를 다시 켜면 사라진다.
  let testing = false;

  async function storedToken() {
    try {
      const token = (await readFile(tokenFile, 'utf8')).trim();
      const kind = TOKEN_KINDS.find((k) => token.startsWith(k.prefix));
      return kind ? { token, ...kind } : null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  // CLI를 실행할 때 쓰는 환경. 저장된 토큰이 있으면 넘긴다.
  async function cliEnv() {
    const env = { ...process.env };
    const stored = await storedToken();
    if (stored) env[stored.env] = stored.token;
    return env;
  }

  async function runCli(args, { timeout, cwd, signal } = {}) {
    const env = await cliEnv();
    return new Promise((resolve) => {
      execFile(CLI, [...CLI_PREFIX_ARGS, ...args], { env, cwd, timeout, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({ error, stdout: String(stdout), stderr: String(stderr) });
      });
    });
  }

  // 화면에 보여 줄 연동 상태
  async function status() {
    const stored = await storedToken();
    const result = {
      installed: false,
      version: null,
      loggedIn: false,
      authMethod: null,
      subscription: null,
      account: null,
      tokenStored: Boolean(stored),
      tokenKind: stored ? stored.label : null,
      lastTest,
    };

    const version = await runCli(['--version'], { timeout: 15_000 });
    if (version.error) return result; // CLI가 없거나 실행되지 않는다.
    result.installed = true;
    result.version = version.stdout.trim().split(/\s+/)[0] || null;

    const auth = await runCli(['auth', 'status', '--json'], { timeout: 20_000 });
    try {
      const info = JSON.parse(auth.stdout);
      result.loggedIn = info.loggedIn === true;
      if (result.loggedIn) {
        result.authMethod = typeof info.authMethod === 'string' ? info.authMethod : null;
        result.subscription = typeof info.subscriptionType === 'string' ? info.subscriptionType : null;
        result.account = typeof info.email === 'string' ? maskEmail(info.email) : null;
      }
    } catch {
      // 상태를 읽지 못하면 로그인되지 않은 것으로 둔다.
    }
    return result;
  }

  async function saveToken(raw) {
    if (typeof raw !== 'string') throw new ClaudeInputError('토큰이 필요합니다.');
    const token = raw.trim();
    if (!TOKEN_SHAPE.test(token) || !TOKEN_KINDS.some((k) => token.startsWith(k.prefix))) {
      throw new ClaudeInputError('토큰 형식이 올바르지 않습니다. `claude setup-token`이 출력한 sk-ant-oat… 값을 그대로 붙여넣어 주세요.');
    }
    await mkdir(secretsDir, { recursive: true });
    await writeFile(tokenFile, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
    await chmod(tokenFile, 0o600).catch(() => {}); // 윈도우에서는 효과가 없다.
    lastTest = null; // 계정이 바뀌었을 수 있으므로 이전 시험 결과는 버린다.
  }

  // 서버에 저장한 토큰을 지운다. 토큰 자체를 무효로 만들지는 않는다.
  async function removeToken() {
    await rm(tokenFile, { force: true });
    lastTest = null;
  }

  // 실제로 Claude를 한 번 불러 본다. 구독 사용량을 아주 조금 쓴다.
  async function test({ model } = {}) {
    if (testing) throw new ClaudeInputError('이미 시험하는 중입니다.');
    testing = true;
    const started = Date.now();
    // 프로젝트 파일을 읽지 않도록 빈 폴더에서 실행한다.
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'weekender-claude-test-'));
    try {
      const run = await runCli(
        ['-p', 'Reply with exactly the single word: OK', '--output-format', 'json', '--tools', '', '--no-session-persistence', ...(model ? ['--model', model] : [])],
        { timeout: 90_000, cwd },
      );
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      const stored = await storedToken();
      const result = { at: new Date().toISOString(), seconds, ...judge(run, stored?.token) };
      if (!model) lastTest = result; // 모델을 지정한 시험은 계정 연결 상태로 치지 않는다.
      return result;
    } finally {
      testing = false;
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 지금 Claude를 부를 수 있는 상태로 보이는지. 토큰이 맞는지까지는 불러 봐야 안다.
  async function ready() {
    const s = await status();
    if (!s.installed) return { ok: false, reason: '서버에서 Claude CLI를 찾을 수 없습니다.' };
    if (!s.loggedIn && !s.tokenStored) return { ok: false, reason: 'Claude 계정이 연결되어 있지 않습니다.' };
    return { ok: true };
  }

  // 정해진 형식(JSON Schema)의 답을 받아 온다. 새벽 보강이 쓴다.
  // 참조할 저장소가 없으면 빈 폴더에서 도구 없이, 있으면 읽기 도구만 주고 실행한다.
  //   → { ok: true, value } | { ok: false, timedOut } | { ok: false, message }
  async function ask(prompt, schema, { repos = [], timeout, signal, model } = {}) {
    const scratch = repos.length ? null : await mkdtemp(path.join(os.tmpdir(), 'weekender-claude-'));
    const args = [
      '-p', prompt,
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema),
      '--no-session-persistence',
      '--strict-mcp-config',
      '--tools', repos.length ? 'Read,Grep,Glob' : '',
    ];
    if (repos.length > 1) args.push('--add-dir', ...repos.slice(1));
    if (model) args.push('--model', model);

    let run;
    try {
      run = await runCli(args, { timeout, cwd: repos[0] || scratch, signal });
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
    return readStructured(run);
  }

  // 주말 실행기가 쓴다. 작업 폴더(cwd) 안에서 파일을 읽고 고칠 수 있게 실행한다.
  // 셸 명령은 WEEKENDER_RUN_ALLOW에 적어 둔 것만 허용한다. 비워 두면 셸 도구를 아예 주지 않는다.
  //   → { ok: true, value } | { ok: false, timedOut } | { ok: false, aborted } | { ok: false, message }
  async function work(prompt, schema, { cwd, timeout, signal, model } = {}) {
    const args = [
      '-p', prompt,
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema),
      '--no-session-persistence',
      '--strict-mcp-config',
      '--permission-mode', 'acceptEdits', // 작업 폴더 안의 파일 수정만 묻지 않고 허용한다.
      '--tools', RUN_ALLOW.length ? 'Read,Grep,Glob,Edit,Write,Bash' : 'Read,Grep,Glob,Edit,Write',
    ];
    if (RUN_ALLOW.length) args.push('--allowedTools', ...RUN_ALLOW);
    if (model) args.push('--model', model);
    return readStructured(await runCli(args, { timeout, cwd, signal }));
  }

  async function readStructured(run) {
    if (run.error?.name === 'AbortError' || run.error?.code === 'ABORT_ERR') return { ok: false, aborted: true };
    if (run.error?.killed) return { ok: false, timedOut: true };

    const token = (await storedToken())?.token;
    let output;
    try {
      output = JSON.parse(run.stdout);
    } catch {
      return { ok: false, message: clip(scrub(run.stderr || run.stdout || '알 수 없는 오류', token), 300) };
    }
    if (output.is_error) {
      return { ok: false, message: clip(scrub(typeof output.result === 'string' ? output.result : '알 수 없는 오류', token), 300) };
    }
    // 구조화 출력은 별도 항목으로 오거나, 결과 글 안에 JSON으로 들어 있다.
    let value = output.structured_output;
    if (!value && typeof output.result === 'string') {
      const match = /\{[\s\S]*\}/.exec(output.result);
      try {
        value = match && JSON.parse(match[0]);
      } catch {
        value = null;
      }
    }
    return { ok: true, value: value ?? null };
  }

  return { name: 'Claude', status, saveToken, removeToken, test, ready, ask, work };
}

// 시험 실행의 결과를 화면에 보여 줄 문장으로 정리한다.
function judge(run, token) {
  if (run.error?.code === 'ENOENT') {
    return { ok: false, message: 'Claude CLI를 찾을 수 없습니다. 서버에 설치되어 있는지 확인하세요.' };
  }
  if (run.error?.killed) {
    return { ok: false, message: '90초 안에 응답이 오지 않았습니다.' };
  }
  try {
    const output = JSON.parse(run.stdout);
    if (output.is_error === false && typeof output.result === 'string') {
      return { ok: true, message: `Claude가 응답했습니다: ${clip(output.result, 60)}` };
    }
    if (typeof output.result === 'string') {
      return { ok: false, message: clip(scrub(output.result, token), 300) };
    }
  } catch {
    // JSON이 아니면 아래에서 원문 일부를 보여 준다.
  }
  const raw = scrub(run.stderr || run.stdout || '알 수 없는 오류', token);
  return { ok: false, message: clip(raw.trim(), 300) };
}

// 오류 문장에 토큰이 섞여 나오지 않게 지운다.
function scrub(text, token) {
  let cleaned = text.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-…');
  if (token) cleaned = cleaned.split(token).join('…');
  return cleaned;
}

function clip(text, max) {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

// 어느 계정인지 알아볼 수 있는 만큼만 보여 준다: ab***@example.com
function maskEmail(email) {
  const at = email.indexOf('@');
  if (at < 1) return null;
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`;
}
