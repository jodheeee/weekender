import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 20_000 });
let wakeReady = false;

// 예약 작업은 현재 사용자 계정으로 등록한다. WakeToRun이 거절되면 절전하지 않는다.
async function ensureWake() {
  if (wakeReady) return;
  if (process.platform !== 'win32' || process.env.WEEKENDER_PACKAGED !== '1') throw new Error('설치된 Windows 앱에서만 자동 절전을 사용할 수 있습니다.');
  const exe = process.execPath.replace(/'/g, "''");
  await ps(`$a=New-ScheduledTaskAction -Execute '${exe}' -Argument '--background';
$t1=New-ScheduledTaskTrigger -Daily -At 00:59;
$t2=New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At 14:59;
$t3=New-ScheduledTaskTrigger -Weekly -DaysOfWeek Saturday -At 08:59;
$s=New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable;
Register-ScheduledTask -TaskName 'WeekenderWake' -Action $a -Trigger @($t1,$t2,$t3) -Settings $s -Description 'Wake Weekender before scheduled work' -Force | Out-Null`);
  wakeReady = true;
}

export async function sleepAfterWork(awake) {
  if (process.env.WEEKENDER_PACKAGED !== '1' || process.env.WEEKENDER_AUTO_SLEEP === 'off') return;
  await ensureWake();
  await awake.pause();
  try {
    await ps(`$p=Add-Type -PassThru -Name Sleep -Namespace Weekender -MemberDefinition '[DllImport("powrprof.dll", SetLastError=true)] public static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);'; if (-not $p::SetSuspendState($false,$false,$false)) { exit 3 }`);
  } finally {
    await awake.resume();
  }
}
