// 회원가입과 로그인. 회사 이메일과 비밀번호로 가입하고, 임직원 목록에 있는 이메일만 가입할 수 있다.
//
//   임직원 목록   config/employees.txt (한 줄에 이메일 하나). WEEKENDER_EMPLOYEES로 다른 파일을 가리킬 수 있다.
//                 확인할 때마다 다시 읽으므로 고치면 바로 반영된다.
//   가입자        data/users.json. 비밀번호는 저장하지 않고, scrypt로 만든 해시와 소금만 둔다.
//   로그인 상태   data/secrets/sessions.json. 브라우저에는 무작위 값을 쿠키로 주고, 서버에는 그 해시만 둔다.
//
// 비밀번호와 세션 값은 어떤 응답에도, 로그에도 내보내지 않는다.

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

const COOKIE = 'weekender_session';
const SESSION_DAYS = 30; // 자동 로그인을 켰을 때
const SHORT_SESSION_HOURS = 12; // 껐을 때
const PASSWORD_MAX = 200;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 같은 이메일로 연달아 틀리면 잠시 막는다.
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createAuth({ dataDir, employeesFile }) {
  const usersFile = path.join(dataDir, 'users.json');
  const secretsDir = path.join(dataDir, 'secrets');
  const sessionsFile = path.join(secretsDir, 'sessions.json');
  const failures = new Map(); // 이메일 → { count, lockedUntil }
  let sessions = null; // 토큰 해시 → { email, expires }
  let queue = Promise.resolve(); // 파일을 고치는 일은 한 번에 하나씩

  const serial = (task) => (queue = queue.then(task, task));

  // ── 파일 ──

  async function employees() {
    try {
      const text = await readFile(employeesFile, 'utf8');
      return new Set(text.split(/\r?\n/).map((line) => line.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean));
    } catch (err) {
      if (err.code === 'ENOENT') return new Set(); // 목록이 없으면 아무도 가입할 수 없다.
      throw err;
    }
  }

  async function readUsers() {
    try {
      return JSON.parse(await readFile(usersFile, 'utf8')).users;
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async function writePrivate(file, value) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await chmod(file, 0o600).catch(() => {}); // 윈도우에서는 효과가 없다.
  }

  async function loadSessions() {
    if (sessions) return sessions;
    try {
      sessions = new Map(Object.entries(JSON.parse(await readFile(sessionsFile, 'utf8'))));
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('로그인 상태 파일을 읽지 못해 비운 채로 시작합니다.');
      sessions = new Map();
    }
    return sessions;
  }

  async function saveSessions() {
    const now = Date.now();
    for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
    await writePrivate(sessionsFile, Object.fromEntries(sessions));
  }

  // ── 입력 확인 ──

  function readEmail(raw) {
    if (typeof raw !== 'string') throw new AuthError(400, '이메일을 입력해 주세요.');
    const email = raw.trim().toLowerCase();
    if (email.length > 254 || !EMAIL_SHAPE.test(email)) throw new AuthError(400, '이메일 형식이 올바르지 않습니다.');
    return email;
  }

  function readPassword(raw) {
    if (typeof raw !== 'string' || !raw) throw new AuthError(400, '비밀번호를 입력해 주세요.');
    if (raw.length > PASSWORD_MAX) throw new AuthError(400, `비밀번호는 ${PASSWORD_MAX}자 이하여야 합니다.`);
    return raw;
  }

  const hashPassword = (password, salt) => scryptAsync(password.normalize('NFKC'), salt, 64);

  // ── 가입, 로그인, 로그아웃 ──

  function signup(rawEmail, rawPassword, remember) {
    return serial(async () => {
      const email = readEmail(rawEmail);
      const password = readPassword(rawPassword);
      if (!(await employees()).has(email)) {
        throw new AuthError(403, '임직원 이메일로 등록되어 있지 않습니다. 회사 이메일을 확인해 주세요.');
      }
      const users = await readUsers();
      if (users.some((u) => u.email === email)) throw new AuthError(409, '이미 가입한 이메일입니다. 로그인해 주세요.');

      const salt = randomBytes(16);
      const hash = await hashPassword(password, salt);
      users.push({ email, salt: salt.toString('base64'), hash: hash.toString('base64'), created: new Date().toISOString() });
      await writePrivate(usersFile, { users });
      return startSession(email, remember);
    });
  }

  async function login(rawEmail, rawPassword, remember) {
    const email = readEmail(rawEmail);
    const password = readPassword(rawPassword);

    const failed = failures.get(email);
    if (failed?.lockedUntil > Date.now()) {
      const minutes = Math.ceil((failed.lockedUntil - Date.now()) / 60_000);
      throw new AuthError(429, `여러 번 틀려 잠시 막았습니다. ${minutes}분 뒤에 다시 시도해 주세요.`);
    }

    const user = (await readUsers()).find((u) => u.email === email);
    // 가입하지 않은 이메일이어도 같은 만큼 계산해서, 걸린 시간으로 가입 여부를 알 수 없게 한다.
    const salt = user ? Buffer.from(user.salt, 'base64') : randomBytes(16);
    const hash = await hashPassword(password, salt);
    const matches = user ? timingSafeEqual(hash, Buffer.from(user.hash, 'base64')) : false;
    // 목록에서 빠진 사람은 가입돼 있어도 들어올 수 없다.
    const allowed = matches && (await employees()).has(email);

    if (!allowed) {
      const count = (failed?.lockedUntil ? 0 : failed?.count || 0) + 1;
      failures.set(email, count >= MAX_FAILURES ? { count, lockedUntil: Date.now() + LOCK_MS } : { count });
      throw new AuthError(401, '이메일 또는 비밀번호가 올바르지 않습니다.');
    }
    failures.delete(email);
    return serial(() => startSession(email, remember));
  }

  // 자동 로그인을 켜면 30일 동안 유지되는 쿠키를 준다.
  // 끄면 브라우저를 닫을 때 사라지는 쿠키를 주고, 서버에서도 12시간 뒤에는 받지 않는다.
  async function startSession(email, remember) {
    const token = randomBytes(32).toString('base64url');
    const life = remember ? SESSION_DAYS * 86_400_000 : SHORT_SESSION_HOURS * 3_600_000;
    (await loadSessions()).set(digest(token), { email, expires: Date.now() + life });
    await saveSessions();
    const maxAge = remember ? `; Max-Age=${SESSION_DAYS * 86_400}` : '';
    return { email, cookie: `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${maxAge}` };
  }

  // 요청의 쿠키로 로그인한 사람을 찾는다. 없으면 null.
  async function userOf(req) {
    const token = cookieOf(req);
    if (!token) return null;
    const session = (await loadSessions()).get(digest(token));
    if (!session || session.expires <= Date.now()) return null;
    if (!(await employees()).has(session.email)) return null; // 목록에서 빠지면 바로 로그아웃된 것으로 본다.
    return { email: session.email };
  }

  function logout(req) {
    return serial(async () => {
      const token = cookieOf(req);
      if (token && (await loadSessions()).delete(digest(token))) await saveSessions();
      return { cookie: `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` };
    });
  }

  // 가입한 사람들의 주소. 알림 메일을 받는 사람이다.
  const emails = async () => (await readUsers()).map((u) => u.email);

  return { signup, login, logout, userOf, emails };
}

function cookieOf(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return null;
}

const digest = (token) => createHash('sha256').update(token).digest('hex');
