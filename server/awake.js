// 절전 방지. 켜 두면 Weekender가 떠 있는 동안 PC가 절전 모드로 들어가지 않는다.
// 새벽 보강, 금요 브리핑, 주말 실행은 PC가 깨어 있어야 제때 돈다.
//
// 화면이 꺼지는 것은 막지 않는다. 덮개를 닫거나 전원을 끄는 것, 사용자가 직접 절전을 누르는 것도 막지 못한다.
// Windows: 작은 PowerShell 프로세스가 SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)를 쥐고 있는다.
// macOS:   caffeinate -i 를 쓴다.
// 두 경우 모두 Weekender가 꺼지면 함께 끝나므로 방지 상태가 남지 않는다.
// 켜고 끄기는 data/awake.json에 둔다. 설치형으로 띄웠을 때(WEEKENDER_APP=1)는 기본이 켬이다.

import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const WINDOWS_SCRIPT = [
  "$s = Add-Type -PassThru -Name Power -Namespace Weekender -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
  '$r = $s::SetThreadExecutionState(2147483649)', // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
  "if ($r -eq 0) { exit 3 }",
  "[Console]::Out.WriteLine('held')",
  '[void][Console]::In.ReadLine()', // 부모가 끝나 입력이 닫히면 함께 끝난다
].join('; ');

export async function createAwake({ dataDir }) {
  const file = path.join(dataDir, 'awake.json');
  const supported = process.platform === 'win32' || process.platform === 'darwin';
  let on = process.env.WEEKENDER_APP === '1';
  let child = null;
  let active = false;

  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (typeof saved.on === 'boolean') on = saved.on;
  } catch { /* 저장된 것이 없으면 기본값 */ }

  function start() {
    if (!supported || child) return;
    const made = process.platform === 'win32'
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
        { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
      : spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'] });
    child = made;
    if (process.platform === 'darwin') active = true;
    made.stdout.on('data', (d) => { if (child === made && String(d).includes('held')) active = true; });
    made.on('error', () => { if (child === made) { child = null; active = false; } });
    made.on('exit', () => { if (child === made) { child = null; active = false; } });
  }

  function stop() {
    if (!child) return;
    const old = child;
    child = null;
    active = false;
    try { old.stdin.end(); } catch { /* 이미 닫힘 */ }
    setTimeout(() => { try { old.kill(); } catch { /* 이미 끝남 */ } }, 1500).unref();
  }

  function status() {
    return { supported, on, active };
  }

  async function set(input) {
    if (typeof input?.on !== 'boolean') return status();
    on = input.on;
    await mkdir(dataDir, { recursive: true });
    await writeFile(file, `${JSON.stringify({ on }, null, 2)}\n`, 'utf8');
    if (on) start(); else stop();
    return status();
  }

  if (on) start();
  process.on('exit', () => { try { child?.kill(); } catch { /* 끝남 */ } });
  return { status, set, pause: async () => stop(), resume: async () => { if (on) start(); } };
}
