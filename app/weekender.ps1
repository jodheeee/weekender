# Weekender 실행기. 서버가 떠 있지 않으면 창 없이 띄우고, 앱 창을 연다.
#   -Background : 서버만 띄운다 (로그인할 때 자동 시작용)
param([switch]$Background)

$root = Split-Path -Parent $PSScriptRoot
$port = 4870
$envFile = Join-Path $root 'config\local.env'
if (Test-Path $envFile) {
  $line = Get-Content $envFile | Where-Object { $_ -match '^\s*PORT\s*=\s*(\d+)' } | Select-Object -First 1
  if ($line -match '(\d+)') { $port = [int]$Matches[1] }
}

function Test-Up {
  $client = New-Object Net.Sockets.TcpClient
  try { $client.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $client.Close() }
}

if (-not (Test-Up)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    Add-Type -AssemblyName PresentationFramework
    [void][Windows.MessageBox]::Show('Node.js를 찾지 못했습니다. Node.js 20 이상을 설치한 뒤 다시 실행해 주세요.', 'Weekender')
    exit 1
  }
  $env:WEEKENDER_APP = '1'   # 설치형으로 띄웠음을 알린다 (절전 방지 기본 켬)
  $env:PORT = "$port"
  $proc = Start-Process -FilePath $node -ArgumentList 'server/index.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'weekender.log') -RedirectStandardError (Join-Path $root 'weekender.err.log')
  Set-Content -Path (Join-Path $root 'weekender.pid') -Value $proc.Id -Encoding ascii
  for ($i = 0; $i -lt 40 -and -not (Test-Up); $i++) { Start-Sleep -Milliseconds 250 }
}

if ($Background) { exit 0 }

# 주소창 없는 앱 창으로 연다. Edge나 Chrome이 없으면 기본 브라우저로 연다.
$url = "http://localhost:$port/"
$browsers = @(
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe')
) | Where-Object { $_ -and (Test-Path $_) }
if ($browsers) { Start-Process -FilePath $browsers[0] -ArgumentList "--app=$url", '--window-size=1180,900' }
else { Start-Process $url }
