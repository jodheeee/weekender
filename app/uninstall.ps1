# Weekender 제거. 바로 가기를 지우고, 실행기로 띄운 서버를 끈다. 데이터(data 폴더)와 소스는 그대로 둔다.

$root = Split-Path -Parent $PSScriptRoot
foreach ($folder in 'Desktop', 'Programs', 'Startup') {
  $path = Join-Path ([Environment]::GetFolderPath($folder)) 'Weekender.lnk'
  if (Test-Path $path) { Remove-Item $path -Confirm:$false }
}

$pidFile = Join-Path $root 'weekender.pid'
if (Test-Path $pidFile) {
  $id = [int](Get-Content $pidFile | Select-Object -First 1)
  $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($proc -and $proc.ProcessName -eq 'node') { Stop-Process -Id $id -Confirm:$false }
  Remove-Item $pidFile -Confirm:$false
}
Write-Host '제거했습니다. 데이터는 data 폴더에 그대로 있습니다.'
