import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createQueue } from '../relay/queue.js';

const dir = await mkdtemp(path.join(os.tmpdir(), 'weekender-queue-'));
try {
  const file = path.join(dir, 'queue.json');
  const sent = [];
  const queue = await createQueue(file, async (job) => sent.push(job.id));
  const job = { id: 'a'.repeat(64), to: 'test@example.com', kind: 'enrich', counts: { done: 1 }, dueAt: new Date(Date.now() - 1000).toISOString() };
  await queue.add(job);
  await queue.add(job);
  await queue.tick();
  assert.deepEqual(sent, [job.id]);
  assert.equal(JSON.parse(await readFile(file, 'utf8'))[0].state, 'sent');
  const restarted = await createQueue(file, async (item) => sent.push(item.id));
  await restarted.tick();
  assert.deepEqual(sent, [job.id]);
  console.log('queue check passed');
} finally { await rm(dir, { recursive: true, force: true }); }
