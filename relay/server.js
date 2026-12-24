// Weekender 알림 중계기. 선택적으로 실행한다.
//
// PC에 설치한 Weekender는 메일 비밀번호를 갖지 않는다. 대신 이 중계기에 "누구에게, 어떤 알림을, 몇 건"만 넘기고,
// 중계기가 관리자 메일 계정으로 로그인해 정해진 양식의 메일을 보낸다. 비밀번호는 이 서버에만 둔다.
//
//   POST /notify  { to, kind: briefing|report|test, counts }   →  { ok: true }
//   GET  /health                                               →  { ok, configured }
//
// 아무 메일이나 보낼 수 있는 창구가 되지 않도록 다음을 지킨다.
//   - 받는 주소는 허용한 도메인(WEEKENDER_RELAY_DOMAINS)만.
//   - 내용은 notices.js의 고정 양식만. 요청에서는 건수(숫자)만 받는다.
//   - 한 주소에 하루 20통, 한 PC(IP)에 한 시간 60통까지.
// 받은 주소와 건수는 저장하지 않는다. 로그에는 시각, 종류, 결과만 남긴다.
//
// 환경 변수 (config/local.env 또는 WEEKENDER_ENV 파일에서도 읽는다)
//   PORT 기본 4880 · HOST 기본 127.0.0.1
//   WEEKENDER_SMTP_HOST / PORT / USER / PASS / WEEKENDER_MAIL_FROM   server/mail.js와 같다
//   WEEKENDER_RELAY_DOMAINS   허용할 받는 도메인. 쉼표로 여러 개

import '../server/env.js';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createMailer, MailError } from '../server/mail.js';
import { KINDS } from '../server/notices.js';
import { createQueue } from './queue.js';

const PORT = Number(process.env.RELAY_PORT || process.env.PORT || 4880);
const HOST = process.env.HOST || '127.0.0.1';
const DOMAINS = (process.env.WEEKENDER_RELAY_DOMAINS || '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
const PER_ADDRESS_DAY = 20;
const PER_IP_HOUR = 60;

delete process.env.WEEKENDER_RELAY_URL; // 중계기는 직접 보낸다
// 켜고 끄기 같은 상태는 쓰지 않는다. 임시 폴더만 넘겨 둔다.
const mailer = await createMailer({ dataDir: path.join(os.tmpdir(), 'weekender-relay'), recipients: () => [] });
const queue = await createQueue(process.env.WEEKENDER_RELAY_QUEUE || path.join(os.homedir(), '.weekender', 'mail-queue.json'),
  (job) => mailer.send(job.kind, job.to, job.counts));

const hits = new Map(); // key → 시각 목록
function allowed(key, limit, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) { hits.set(key, list); return false; }
  list.push(now);
  hits.set(key, list);
  return true;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 86_400_000)) hits.delete(k); }, 3_600_000).unref();

const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };

async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 4096) throw new MailError('요청이 너무 큽니다.'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new MailError('요청 형식을 확인해 주세요.'); }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, configured: mailer.status().configured });
    if (req.method !== 'POST' || !['/notify', '/schedule'].includes(url.pathname)) return send(res, 404, { error: '없는 주소입니다.' });
    // 브라우저에서 온 요청은 받지 않는다. Weekender 프로그램만 부른다.
    if (req.headers.origin) return send(res, 403, { error: '허용하지 않는 요청입니다.' });

    if (!DOMAINS.length) return send(res, 503, { error: '알림을 받을 이메일 도메인이 설정되지 않았습니다.' });

    const ip = req.socket.remoteAddress || '';
    if (!allowed(`ip:${ip}`, PER_IP_HOUR, 3_600_000)) return send(res, 429, { error: '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.' });

    const body = await readJson(req);
    const to = typeof body?.to === 'string' ? body.to.trim().toLowerCase() : '';
    const kind = body?.kind;
    if (!KINDS.includes(kind)) return send(res, 400, { error: '없는 알림 종류입니다.' });
    if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}$/.test(to) || !DOMAINS.includes(to.split('@')[1])) {
      return send(res, 400, { error: `허용된 이메일 도메인으로만 보낼 수 있습니다.` });
    }
    if (!allowed(`to:${to}`, PER_ADDRESS_DAY, 86_400_000)) return send(res, 429, { error: '이 주소로 오늘 보낼 수 있는 알림을 다 보냈습니다.' });

    try {
      const counts = body.counts && typeof body.counts === 'object' ? body.counts : {};
      if (url.pathname === '/schedule') {
        if (!mailer.status().configured) return send(res, 503, { error: '메일 서버가 설정되지 않았습니다.' });
        const due = Date.parse(body.dueAt);
        if (typeof body.id !== 'string' || !/^[a-f0-9]{64}$/.test(body.id) ||
            !Number.isFinite(due) || due < Date.now() - 60_000 || due > Date.now() + 8 * 86_400_000) {
          return send(res, 400, { error: '예약 시각 또는 ID가 올바르지 않습니다.' });
        }
        await queue.add({ id: body.id, to, kind, counts, dueAt: new Date(due).toISOString() });
        return send(res, 202, { ok: true });
      }
      await mailer.send(kind, to, counts);
    } catch (err) {
      console.error(new Date().toISOString(), kind, '실패', String(err.message || err).slice(0, 160));
      return send(res, err instanceof MailError ? 400 : 502, { error: err instanceof MailError ? err.message : '메일을 보내지 못했습니다. 알림 서버의 메일 설정을 확인해 주세요.' });
    }
    console.log(new Date().toISOString(), kind, '보냄');
    return send(res, 200, { ok: true });
  } catch (err) {
    if (err instanceof MailError) return send(res, 400, { error: err.message });
    console.error(err);
    return send(res, 500, { error: '서버 오류가 발생했습니다.' });
  }
});

server.listen(PORT, HOST, () => {
  const state = mailer.status();
  console.log(`Weekender 알림 중계기: http://${HOST}:${PORT}  (메일 서버: ${state.configured ? state.host : '설정되지 않음'}, 허용 도메인: ${DOMAINS.join(', ')})`);
});
