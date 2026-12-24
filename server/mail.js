// 알림 메일. 금요 브리핑이 만들어졌을 때와 주말 작업 보고서가 만들어졌을 때 가입자에게 알린다.
//
// 메일은 "보러 오라"는 알림일 뿐이다. 본문에는 건수와 화면 주소만 넣고, 업무 제목이나 내용은 넣지 않는다.
// 내용은 로그인한 화면에서 본다. 받는 사람은 가입한 사람 모두이고, 한 사람에게 한 통씩 따로 보낸다.
//
// 외부 라이브러리 없이 SMTP로 직접 보낸다.
//
// 환경 변수
//   WEEKENDER_SMTP_HOST   메일 서버 주소. 없으면 메일을 보내지 않는다.
//   WEEKENDER_SMTP_PORT   기본 587. 465면 처음부터 TLS로 접속한다.
//   WEEKENDER_SMTP_USER   로그인 계정. 없으면 로그인하지 않는다 (사내 릴레이).
//   WEEKENDER_SMTP_PASS   로그인 비밀번호. 화면이나 데이터 파일에 두지 않고 환경 변수로만 받는다.
//   WEEKENDER_MAIL_FROM   보내는 주소. 기본은 WEEKENDER_SMTP_USER.
//   WEEKENDER_SMTP_TLS    off면 TLS 없이 보낸다. 이때는 메일 서버가 같은 기계(127.0.0.1)일 때만 로그인한다.
//   WEEKENDER_URL         메일에 넣을 화면 주소. 예: http://localhost:4870
//
//   WEEKENDER_RELAY_URL   알림 중계기 주소. 메일 서버 설정이 없고 이 값이 있으면 중계기에 발송을 맡긴다.
//
// 보내는 길은 둘이다.
//   직접: 이 프로그램이 메일 서버에 로그인해 보낸다 (WEEKENDER_SMTP_HOST). 알림 중계기 자신이 이 방식을 쓴다.
//   중계: 사내 서버의 알림 중계기(relay/server.js)에 받는 주소, 알림 종류, 건수만 넘긴다.
//         PC에 설치해 쓸 때의 기본이다. 메일 비밀번호를 PC에 두지 않아도 된다.
// 양식은 notices.js에 고정되어 있다.
//
// 받는 사람: 설치형(single)에서는 Alerts 창에 적어 둔 주소 하나, 그렇지 않으면 가입한 사람 모두.
//
// 켜고 끄기는 data/mail.json에 둔다.

import { randomBytes, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { buildNotice } from './notices.js';

export class MailError extends Error {}

const ADDRESS = /^[^\s<>@,;:"]+@[^\s<>@,;:"]+\.[^\s<>@,;:"]+$/;
const TIMEOUT_MS = 20_000;

export async function createMailer({ dataDir, recipients, single = false }) {
  const env = process.env;
  const host = env.WEEKENDER_SMTP_HOST || '';
  const port = Number(env.WEEKENDER_SMTP_PORT) || 587;
  const user = env.WEEKENDER_SMTP_USER || '';
  const pass = env.WEEKENDER_SMTP_PASS || '';
  const from = env.WEEKENDER_MAIL_FROM || user;
  // 같은 기계의 메일 서버와는 암호화 없이도 로그인한다. 밖으로 나가지 않는 연결이기 때문이다.
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const useTls = env.WEEKENDER_SMTP_TLS !== 'off';
  const url = (env.WEEKENDER_URL || '').replace(/\/+$/, '');
  const relay = host ? '' : (env.WEEKENDER_RELAY_URL || '').replace(/\/+$/, '');
  const file = path.join(dataDir, 'mail.json');
  let to = ''; // 설치형에서 알림을 받을 주소

  let on = { briefing: true, report: true, enrich: true };
  let last = null; // 마지막으로 보낸 결과 { at, kind, ok, sent, message }
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    on = { briefing: saved.briefing !== false, report: saved.report !== false, enrich: saved.enrich !== false };
    last = saved.last || null;
    if (typeof saved.to === 'string' && ADDRESS.test(saved.to)) to = saved.to;
  } catch { /* 처음이면 둘 다 켠 채로 시작한다 */ }

  const problem = () => {
    if (relay) return '';
    if (!host) return '메일 서버가 설정되지 않았습니다.';
    if (!ADDRESS.test(from)) return '보내는 주소가 설정되지 않았습니다.';
    return '';
  };

  const save = async () => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, `${JSON.stringify({ ...on, to: to || undefined, last }, null, 2)}\n`, 'utf8');
  };

  function status() {
    // 계정과 비밀번호는 화면에 내보내지 않는다. 로그인하는지만 알려 준다.
    return { configured: !problem(), problem: problem() || undefined, mode: relay ? 'relay' : 'direct', single, to: single ? to : undefined, host: host || undefined, port, login: Boolean(user), from: from || undefined, url: url || undefined, on: { ...on }, last };
  }

  async function set(input) {
    for (const key of ['briefing', 'report', 'enrich']) if (typeof input?.[key] === 'boolean') on[key] = input[key];
    if (single && typeof input?.to === 'string') {
      const next = input.to.trim();
      if (next && !ADDRESS.test(next)) throw new MailError('메일 주소를 확인해 주세요.');
      to = next;
    }
    await save();
    return status();
  }

  // 알림을 보낸다. 꺼져 있거나 설정이 없으면 조용히 넘어간다. 실패해도 예외를 던지지 않는다.
  const audience = async () => (single ? (to ? [to] : []) : recipients());

  async function notify(kind, counts) {
    if (!on[kind] || problem()) return null;
    return record(kind, await audience(), counts);
  }

  // PC가 절전 중이어도 발송되도록 중계기에 예약을 영속 저장한다.
  async function schedule(kind, counts, dueAt, key) {
    if (!on[kind]) return true;
    if (!relay) throw new MailError('예약 메일은 알림 중계기 설정이 필요합니다.');
    const addresses = await audience();
    if (!addresses.length) return true;
    for (const address of addresses) {
      const id = createHash('sha256').update(`${key}\0${kind}\0${address}`).digest('hex');
      let res;
      try {
        res = await fetch(`${relay}/schedule`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, to: address, kind, counts, dueAt }), signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch { throw new MailError('알림 서버에 예약을 저장하지 못했습니다.'); }
      if (!res.ok) throw new MailError((await res.json().catch(() => ({}))).error || `알림 예약 실패 (${res.status})`);
    }
    return true;
  }

  // 시험 메일은 설정이 없거나 실패하면 그 이유를 알려 준다.
  async function test(address) {
    if (problem()) throw new MailError(`${problem()} 서버의 환경 변수를 확인해 주세요.`);
    const target = single ? to : address;
    if (!target) throw new MailError('알림 받을 메일 주소를 먼저 적어 주세요.');
    const result = await record('test', [target], {});
    if (!result.ok) throw new MailError(`보내지 못했습니다: ${result.message}`);
    return status();
  }

  // 정해진 양식의 알림 한 통을 한 주소로 보낸다. 알림 중계기가 쓴다. 실패하면 예외를 던진다.
  async function send(kind, address, counts) {
    const notice = buildNotice(kind, counts);
    if (!notice) throw new MailError('없는 알림 종류입니다.');
    if (!ADDRESS.test(address)) throw new MailError('메일 주소를 확인해 주세요.');
    if (problem()) throw new MailError(problem());
    await deliver(address, notice.subject, [...notice.lines, ...(url ? ['', url] : [])].join('\r\n'));
  }

  // 중계기에 맡긴다. 넘기는 것은 받는 주소, 알림 종류, 건수뿐이다.
  async function viaRelay(kind, address, counts) {
    let res;
    try {
      res = await fetch(`${relay}/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: address, kind, counts }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error('알림 서버에 연결하지 못했습니다. 사내망에 연결되어 있는지 확인해 주세요.');
    }
    if (res.ok) return;
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `알림 서버가 거절했습니다 (${res.status})`);
  }

  async function record(kind, addresses, counts) {
    const list = [...new Set(addresses)].filter((address) => ADDRESS.test(address));
    let sent = 0;
    let message = '';
    for (const address of list) {
      try {
        if (relay) await viaRelay(kind, address, counts);
        else await send(kind, address, counts);
        sent += 1;
      } catch (err) {
        message = String(err.message || err).replace(/\s+/g, ' ').slice(0, 200);
        console.error('알림 메일을 보내지 못했습니다:', message);
      }
    }
    last = { at: new Date().toISOString(), kind, ok: sent === list.length && sent > 0, sent, message: message || (list.length ? '' : '받는 사람이 없습니다.') };
    await save().catch(() => {});
    return last;
  }

  // ── SMTP ──

  async function deliver(to, subject, text) {
    const implicit = port === 465;
    let socket = implicit ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let talk = conversation(socket);
    try {
      await talk.expect(220);
      const name = 'weekender.local';
      let hello = await talk.send(`EHLO ${name}`, 250);

      if (!implicit && useTls) {
        if (!hello.lines.some((l) => /STARTTLS/i.test(l))) throw new Error('메일 서버가 TLS를 지원하지 않습니다. 사내 릴레이라면 WEEKENDER_SMTP_TLS=off로 두세요.');
        await talk.send('STARTTLS', 220);
        talk.detach();
        socket = tls.connect({ socket, servername: host });
        talk = conversation(socket);
        await new Promise((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject); });
        hello = await talk.send(`EHLO ${name}`, 250);
      }

      if (user) {
        // 비밀번호는 암호화된 연결에서만 보낸다.
        if (!implicit && !useTls && !local) throw new Error('TLS를 끈 채로는 다른 기계의 메일 서버에 로그인하지 않습니다. 비밀번호는 암호화된 연결이나 같은 기계 안에서만 보냅니다.');
        await talk.send(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`, 235);
      }

      await talk.send(`MAIL FROM:<${from}>`, 250);
      await talk.send(`RCPT TO:<${to}>`, 250);
      await talk.send('DATA', 354);
      await talk.send(`${message(to, subject, text)}\r\n.`, 250);
      await talk.send('QUIT', 221).catch(() => {});
    } finally {
      socket.destroy();
    }
  }

  function message(to, subject, text) {
    const body = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
    return [
      `From: Weekender <${from}>`,
      `To: <${to}>`,
      `Subject: ${encodeHeader(subject)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${randomBytes(12).toString('hex')}@weekender.local>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
    ].join('\r\n');
  }

  return { status, set, notify, schedule, test, send };
}

// 한글 제목은 그대로 보낼 수 없어 여러 조각의 encoded-word로 나눈다.
function encodeHeader(text) {
  const words = [];
  let chunk = '';
  for (const ch of String(text).replace(/[\r\n]+/g, ' ')) {
    if (Buffer.byteLength(chunk + ch) > 39) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}

// 서버의 답을 한 건씩 받는다. 여러 줄 답("250-…")은 마지막 줄("250 …")까지 모아 한 건으로 친다.
function conversation(socket) {
  let buffer = '';
  let lines = [];
  const replies = [];
  const waiters = [];
  let failure = null;

  const settle = () => {
    while (waiters.length && (replies.length || failure)) {
      const waiter = waiters.shift();
      if (replies.length) waiter.resolve(replies.shift());
      else waiter.reject(failure);
    }
  };
  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i).replace(/\r$/, '');
      buffer = buffer.slice(i + 1);
      lines.push(line);
      if (/^\d{3}( |$)/.test(line)) {
        replies.push({ code: Number(line.slice(0, 3)), lines });
        lines = [];
      }
    }
    settle();
  };
  const fail = (err) => {
    failure = failure || err;
    settle();
  };
  const onError = (err) => fail(err);
  const onClose = () => fail(new Error('메일 서버가 연결을 끊었습니다.'));
  const onTimeout = () => {
    fail(new Error('메일 서버가 응답하지 않습니다.'));
    socket.destroy();
  };

  socket.setTimeout(TIMEOUT_MS);
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);
  socket.on('timeout', onTimeout);

  const next = () => new Promise((resolve, reject) => {
    waiters.push({ resolve, reject });
    settle();
  });

  async function expect(code) {
    const reply = await next();
    // 서버가 한 말에는 계정 정보가 섞일 수 있어 숫자와 첫 줄만 남긴다.
    if (reply.code !== code) throw new Error(`메일 서버가 거절했습니다 (${reply.code} ${String(reply.lines.at(-1) || '').slice(4, 120)})`);
    return reply;
  }

  return {
    expect,
    send(line, code) {
      socket.write(`${line}\r\n`);
      return expect(code);
    },
    // STARTTLS로 갈아탈 때 평문 소켓에서 손을 뗀다.
    detach() {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.off('timeout', onTimeout);
    },
  };
}
