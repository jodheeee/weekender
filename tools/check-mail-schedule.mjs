import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMailer } from '../server/mail.js';

const dir = await mkdtemp(path.join(os.tmpdir(), 'weekender-mail-'));
const received = [];
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  received.push({ path: req.url, body: JSON.parse(body) });
  res.writeHead(202, { 'Content-Type': 'application/json' });
  res.end('{"ok":true}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  process.env.WEEKENDER_RELAY_URL = `http://127.0.0.1:${server.address().port}`;
  const mailer = await createMailer({ dataDir: dir, recipients: () => [], single: true });
  await mailer.set({ to: 'test@example.com' });
  const dueAt = new Date(Date.now() + 60_000).toISOString();
  await mailer.schedule('enrich', { done: 2 }, dueAt, 'night-1');
  assert.equal(received.length, 1);
  assert.equal(received[0].path, '/schedule');
  assert.equal(received[0].body.to, 'test@example.com');
  assert.equal(received[0].body.dueAt, dueAt);
  assert.match(received[0].body.id, /^[a-f0-9]{64}$/);
  console.log('mail schedule check passed');
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
