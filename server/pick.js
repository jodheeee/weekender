// 폴더 선택 창. 설치형에서 작업 디렉토리를 고를 때 쓴다. 이 PC의 화면에 Windows 폴더 선택 창을 띄운다.
// 고르면 전체 경로를, 취소하면 빈 문자열을 돌려준다. Windows에서만 된다.

import { spawn } from 'node:child_process';

const SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  // 다른 창 뒤에 숨지 않도록 맨 위에 뜨는 보이지 않는 창을 주인으로 삼는다.
  "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }",
  '$owner.Show(); $owner.Activate()',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$dialog.Description = '작업 디렉토리로 쓸 git 저장소 폴더를 고르세요.'",
  '$dialog.ShowNewFolderButton = $false',
  "if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($dialog.SelectedPath) }",
  '$owner.Close()',
].join('; ');

export const canPick = process.platform === 'win32';
let open = null; // 창은 한 번에 하나만 띄운다

export function pickFolder() {
  if (!canPick) return Promise.resolve('');
  if (open) return open;
  open = new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => child.kill(), 5 * 60_000); // 열어 둔 채 잊은 창은 닫는다
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    const done = () => { clearTimeout(timer); open = null; resolve(out.trim()); };
    child.on('error', done);
    child.on('exit', done);
  });
  return open;
}
