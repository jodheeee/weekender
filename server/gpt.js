// GPT 연동. OpenAI의 Codex CLI를 화면 없이 실행할 수 있는 상태인지 확인하고, 계정을 연결한다.
// 구조는 Claude 연동(claude.js)과 같다.
//
// 계정을 연결하는 방법은 두 가지다.
//   A. API 키 저장: 화면에 붙여넣은 OpenAI API 키로 Weekender 전용 Codex 설정 폴더
//      (data/secrets/codex-home)에 로그인해 둔다. 서버 사용자의 원래 Codex 로그인은 건드리지 않는다.
//   B. 서버에서 직접 로그인: 서버에 접속해 `codex login`을 실행한다.
//      이 경우 서버는 저장하는 것이 없고 CLI가 알려 주는 상태만 읽는다.
//
// 키는 어떤 API 응답에도, 로그에도 내보내지 않는다.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [CLI, CLI_PREFIX_ARGS] = resolveCli();

// 실행할 Codex CLI를 정한다. 윈도우에서는 npm이 만든 codex.cmd를 직접 실행할 수 없어서
// 그 옆에 있는 스크립트를 node로 실행한다.
function resolveCli() {
  const prefix = JSON.parse(process.env.WEEKENDER_CODEX_BIN_ARGS || '[]');
  if (process.env.WEEKENDER_CODEX_BIN) return [process.env.WEEKENDER_CODEX_BIN, prefix];
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (dir && existsSync(path.join(dir, 'codex.cmd')) && existsSync(script)) return [process.execPath, [script]];
    }
  }
  return ['codex', prefix];
}

// 쓸 모델. 비워 두면 Codex 설정(~/.codex/config.toml)에 적힌 모델을 따른다.
const MODEL_ARGS = process.env.WEEKENDER_GPT_MODEL ? ['--model', process.env.WEEKENDER_GPT_MODEL] : [];

const KEY_SHAPE =/^sk-[A-Za-z0-9_-]{20,400}$/;
const KEY_LABEL = 'API 키';

export class GptInputError extends Error {}

export function createGpt(dataDir) {
  const keyHome = path.join(dataDir, 'secrets', 'codex-home'); // 키로 로그인해 둔 전용 설정 폴더
  let lastTest = null; // 마지막 호출 시험 결과. 서버를 다시 켜면 사라진다.
  let testing = false;

  async function keyStored() {
    try {
      await access(path.join(keyHome, 'auth.json'));
      return true;
    } catch {
      return false;
    }
  }

  // 키를 저장해 두었으면 전용 설정 폴더로, 아니면 서버 사용자의 Codex 설정 그대로 실행한다.
  async function runCli(args, { timeout, cwd, input = '', home, signal } = {}) {
    const env = { ...process.env };
    if (home || (await keyStored())) env.CODEX_HOME = home || keyHome;
    return new Promise((resolve) => {
      const child = execFile(
        CLI,
        [...CLI_PREFIX_ARGS, ...args],
        { env, cwd, timeout, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout), stderr: String(stderr) }),
      );
      child.stdin?.on('error', () => {}); // CLI가 없으면 쓰기에 실패한다. 결과는 위 콜백이 알려 준다.
      child.stdin?.end(input); // 입력을 닫아 두지 않으면 CLI가 입력을 기다린다.
    });
  }

  // 화면에 보여 줄 연동 상태. Claude 연동과 같은 모양이다.
  async function status() {
    const stored = await keyStored();
    const result = {
      installed: false,
      version: null,
      loggedIn: false,
      authMethod: null,
      subscription: null,
      account: null,
      tokenStored: stored,
      tokenKind: stored ? KEY_LABEL : null,
      lastTest,
    };

    const version = await runCli(['--version'], { timeout: 15_000 });
    if (version.error) return result; // CLI가 없거나 실행되지 않는다.
    result.installed = true;
    result.version = version.stdout.trim().split(/\s+/).pop() || null;

    // 로그인되어 있으면 "Logged in using ChatGPT"처럼 답하고 0으로 끝난다.
    const auth = await runCli(['login', 'status'], { timeout: 20_000 });
    const method = /Logged in using ([^\n\r]+)/i.exec(`${auth.stdout}\n${auth.stderr}`);
    result.loggedIn = !auth.error && Boolean(method);
    if (result.loggedIn) result.authMethod = clip(method[1].replace(/\s*-\s*sk-.*$/, ''), 40);
    return result;
  }

  async function saveKey(raw) {
    if (typeof raw !== 'string') throw new GptInputError('API 키가 필요합니다.');
    const key = raw.trim();
    if (!KEY_SHAPE.test(key) || key.startsWith('sk-ant-')) {
      throw new GptInputError('키 형식이 올바르지 않습니다. OpenAI에서 만든 sk-… 값을 그대로 붙여넣어 주세요.');
    }
    await rm(keyHome, { recursive: true, force: true });
    await mkdir(keyHome, { recursive: true, mode: 0o700 });
    const login = await runCli(['login', '--with-api-key'], { timeout: 30_000, input: `${key}\n`, home: keyHome });
    lastTest = null; // 계정이 바뀌었을 수 있으므로 이전 시험 결과는 버린다.
    if (login.error || !(await keyStored())) {
      await rm(keyHome, { recursive: true, force: true });
      const reason = login.error?.code === 'ENOENT' ? '서버에서 Codex CLI를 찾을 수 없습니다.' : clip(scrub(login.stderr || login.stdout, key), 200);
      throw new GptInputError(`키를 저장하지 못했습니다. ${reason}`);
    }
  }

  // 서버에 저장한 키를 지운다. 키 자체를 무효로 만들지는 않는다.
  async function removeKey() {
    await rm(keyHome, { recursive: true, force: true });
    lastTest = null;
  }

  // 실제로 GPT를 한 번 불러 본다. 사용량을 아주 조금 쓴다.
  async function test({ model } = {}) {
    if (testing) throw new GptInputError('이미 시험하는 중입니다.');
    testing = true;
    const started = Date.now();
    // 프로젝트 파일을 읽지 않도록 빈 폴더에서, 읽기 전용으로 실행한다.
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'weekender-gpt-test-'));
    const answerFile = path.join(cwd, 'answer.txt');
    try {
      const run = await runCli(
        ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--color', 'never',
          ...(model ? ['--model', model] : MODEL_ARGS), '--output-last-message', answerFile, 'Reply with exactly the single word: OK'],
        { timeout: 120_000, cwd },
      );
      const answer = await readFile(answerFile, 'utf8').catch(() => '');
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      const result = { at: new Date().toISOString(), seconds, ...judge(run, answer) };
      if (!model) lastTest = result; // 모델을 지정한 시험은 계정 연결 상태로 치지 않는다.
      return result;
    } finally {
      testing = false;
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 지금 GPT를 부를 수 있는 상태로 보이는지. 키가 맞는지까지는 불러 봐야 안다.
  async function ready() {
    const s = await status();
    if (!s.installed) return { ok: false, reason: '서버에서 Codex CLI를 찾을 수 없습니다.' };
    if (!s.loggedIn) return { ok: false, reason: 'GPT 계정이 연결되어 있지 않습니다.' };
    return { ok: true };
  }

  // 정해진 형식(JSON Schema)의 답을 받아 온다. 새벽 보강이 쓴다.
  // Codex는 도구를 뺄 수 없어서, 읽기 전용 샌드박스로 실행해 아무것도 고치지 못하게 한다.
  //   → { ok: true, value } | { ok: false, timedOut } | { ok: false, message }
  function ask(prompt, schema, { repos = [], timeout, signal, model } = {}) {
    return structured(prompt, schema, { sandbox: 'read-only', repos, timeout, signal, model });
  }

  // 주말 실행기가 쓴다. 작업 폴더(cwd) 안에서만 쓸 수 있는 샌드박스로 실행한다. 네트워크는 막혀 있다.
  //   → { ok: true, value } | { ok: false, timedOut } | { ok: false, aborted } | { ok: false, message }
  function work(prompt, schema, { cwd, timeout, signal, model } = {}) {
    return structured(prompt, schema, { sandbox: 'workspace-write', cwd, timeout, signal, model });
  }

  async function structured(prompt, schema, { sandbox, repos = [], cwd, timeout, signal, model }) {
    const scratch = await mkdtemp(path.join(os.tmpdir(), 'weekender-gpt-'));
    const schemaFile = path.join(scratch, 'schema.json');
    const answerFile = path.join(scratch, 'answer.json');
    try {
      await writeFile(schemaFile, JSON.stringify(schema), 'utf8');
      const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', sandbox, '--color', 'never',
        ...(model ? ['--model', model] : MODEL_ARGS), '--output-schema', schemaFile, '--output-last-message', answerFile];
      for (const repo of repos.slice(1)) args.push('--add-dir', repo);
      // 글이 길고 여러 줄이라 인자 대신 표준 입력으로 건넨다.
      const run = await runCli(args, { timeout, cwd: cwd || repos[0] || scratch, input: prompt, signal });
      if (run.error?.name === 'AbortError' || run.error?.code === 'ABORT_ERR') return { ok: false, aborted: true };
      if (run.error?.killed) return { ok: false, timedOut: true };

      const answer = await readFile(answerFile, 'utf8').catch(() => '');
      if (run.error || !answer.trim()) return { ok: false, message: judge(run, '').message };
      try {
        return { ok: true, value: JSON.parse(answer) };
      } catch {
        return { ok: true, value: null }; // 형식에 맞지 않는 답
      }
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { name: 'GPT', status, saveKey, removeKey, test, ready, ask, work };
}

// 시험 실행의 결과를 화면에 보여 줄 문장으로 정리한다.
function judge(run, answer) {
  if (run.error?.code === 'ENOENT') {
    return { ok: false, message: 'Codex CLI를 찾을 수 없습니다. 서버에 설치되어 있는지 확인하세요.' };
  }
  if (run.error?.killed) return { ok: false, message: '120초 안에 응답이 오지 않았습니다.' };
  if (!run.error && answer.trim()) return { ok: true, message: `GPT가 응답했습니다: ${clip(answer, 60)}` };

  // 실패하면 CLI가 남긴 글에서 오류로 보이는 마지막 줄을 보여 준다.
  const lines = scrub(`${run.stderr}\n${run.stdout}`).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errorLine = lines.reverse().find((l) => /error|unauthorized|401|403|429|denied|failed|invalid/i.test(l));
  // 오류가 JSON으로 오면 그 안의 설명만 꺼낸다.
  const inner = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(errorLine || '');
  let message = errorLine || lines[0] || '알 수 없는 오류';
  if (inner) {
    try {
      message = JSON.parse(`"${inner[1]}"`);
    } catch {
      // 꺼내지 못하면 원문을 그대로 보여 준다.
    }
  }
  return { ok: false, message: clip(message, 300) };
}

// 오류 문장에 키가 섞여 나오지 않게 지운다.
function scrub(text, key) {
  let cleaned = String(text).replace(/sk-[A-Za-z0-9_*-]{8,}/g, 'sk-…');
  if (key) cleaned = cleaned.split(key).join('…');
  return cleaned;
}

function clip(text, max) {
  const oneLine = String(text).replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}
