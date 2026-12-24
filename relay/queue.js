import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// 중계기 재시작 뒤에도 예약을 유지한다. id는 발신 PC가 같은 결과를 다시 등록할 때 중복을 막는다.
export async function createQueue(file, send) {
  let jobs = [];
  try { jobs = JSON.parse(await readFile(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  let saving = Promise.resolve();
  const save = () => {
    saving = saving.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      await writeFile(temp, `${JSON.stringify(jobs, null, 2)}\n`);
      await rename(temp, file);
    });
    return saving;
  };
  async function add(job) {
    if (jobs.some((it) => it.id === job.id)) return;
    jobs.push({ ...job, state: 'pending', attempts: 0 });
    await save();
  }
  let working = false;
  async function tick() {
    if (working) return;
    working = true;
    try {
      const due = jobs.filter((job) => job.state === 'pending' && Date.parse(job.dueAt) <= Date.now());
      for (const job of due) {
        job.state = 'sending';
        await save();
        try {
          await send(job);
          job.state = 'sent';
          job.sentAt = new Date().toISOString();
        } catch (err) {
          job.attempts += 1;
          job.state = job.attempts < 5 ? 'pending' : 'failed';
          job.dueAt = new Date(Date.now() + 5 * 60_000).toISOString();
          console.error('예약 메일 발송 실패:', err.message);
        }
        await save();
      }
    } finally { working = false; }
  }
  // 전송 직전 중계기가 중단됐으면 재시도한다. 중복 가능성은 SMTP 확인 이후 종료된 경우에 한정된다.
  for (const job of jobs) if (job.state === 'sending') job.state = 'pending';
  if (jobs.some((job) => job.state === 'pending')) await save();
  setInterval(() => tick().catch(console.error), 30_000).unref();
  tick().catch(console.error);
  return { add, tick };
}
