# Weekender 설치. 바로 가기 세 개를 만들고 앱을 띄운다. 관리자 권한은 필요 없다.
#   바탕 화면, 시작 메뉴 : Weekender 열기
#   시작프로그램          : 로그인할 때 서버만 조용히 띄우기
# 지우려면 app\uninstall.ps1을 실행한다. 데이터(data 폴더)는 그대로 둔다.

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $PSScriptRoot 'weekender.ps1'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'Node.js를 찾지 못했습니다. Node.js 20 이상을 먼저 설치해 주세요.'; exit 1 }
$major = [int]((& node -v) -replace '^v(\d+).*', '$1')
if ($major -lt 20) { Write-Host "Node.js 20 이상이 필요합니다 (지금 v$major)."; exit 1 }

$shell = New-Object -ComObject WScript.Shell
function New-Link($path, $arguments, $description) {
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`" $arguments"
  $link.WorkingDirectory = $root
  $link.WindowStyle = 7
  $link.Description = $description
  $link.Save()
}

New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Weekender.lnk') '' 'Weekender 열기'
New-Link (Join-Path ([Environment]::GetFolderPath('Programs')) 'Weekender.lnk') '' 'Weekender 열기'
New-Link (Join-Path ([Environment]::GetFolderPath('Startup')) 'Weekender.lnk') '-Background' 'Weekender 서버 자동 시작'

Write-Host '설치했습니다. 바탕 화면과 시작 메뉴의 Weekender로 엽니다. 로그인하면 자동으로 뜹니다.'
if (-not (Test-Path (Join-Path $root 'config\local.env'))) {
  Write-Host '알림 메일을 쓰려면 config\local.env.example을 config\local.env로 복사해 값을 채워 주세요.'
}
& $launcher
