# Runs one of Mantel's Node programs on the Windows wall and keeps it running (David, 2026-12-09), in place of the
# Pi's systemd units: restarts it 3 s after it stops, and writes its output to a log that rolls over at -MaxLogMB,
# keeping -Keep old files. Started by the "Mantel Server" and "Mantel Screen" logon tasks (install-mantel.ps1).
#
#   -Name     server | screen     (the log file's name)
#   -Script   dist\server.js | dist\screen-cli.js, relative to the checkout
#   -EnvFile  the settings file Node reads with --env-file (default C:\ProgramData\Mantel\mantel.env)
param(
  [Parameter(Mandatory = $true)][ValidateSet('server', 'screen')][string]$Name,
  [Parameter(Mandatory = $true)][string]$Script,
  [string]$EnvFile = (Join-Path $env:ProgramData 'Mantel\mantel.env'),
  [int]$MaxLogMB = 10,
  [int]$Keep = 5
)
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root
$logDir = Join-Path $env:ProgramData 'Mantel\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "$Name.log"
$max = $MaxLogMB * 1MB

function Roll {
  for ($i = $Keep - 1; $i -ge 1; $i--) {
    $from = "$log.$i"
    if (Test-Path $from) { Move-Item -Force $from "$log.$($i + 1)" }
  }
  if (Test-Path $log) { Move-Item -Force $log "$log.1" }
  if (Test-Path "$log.$($Keep + 1)") { Remove-Item -Force "$log.$($Keep + 1)" }
}

function Open-Log {
  if ((Test-Path $log) -and ((Get-Item $log).Length -gt $max)) { Roll }
  $w = New-Object System.IO.StreamWriter($log, $true)
  $w.AutoFlush = $true
  return $w
}

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
$script:w = Open-Log
if (-not $node) { $script:w.WriteLine("$(Get-Date -Format s) node.exe is not on the PATH; install Node.js 22 LTS"); $script:w.Dispose(); exit 1 }
if (-not (Test-Path $EnvFile)) { $script:w.WriteLine("$(Get-Date -Format s) no settings file at $EnvFile"); $script:w.Dispose(); exit 1 }
$script:w.Dispose()

while ($true) {
  $script:w = Open-Log
  $script:w.WriteLine("$(Get-Date -Format s) starting $Script")
  & $node "--env-file=$EnvFile" (Join-Path $root $Script) 2>&1 | ForEach-Object {
    $script:w.WriteLine("$(Get-Date -Format s) $_")
    if ($script:w.BaseStream.Length -gt $max) { $script:w.Dispose(); Roll; $script:w = Open-Log }
  }
  $script:w.WriteLine("$(Get-Date -Format s) $Script stopped (exit $LASTEXITCODE); starting again in 3 s")
  $script:w.Dispose()
  Start-Sleep -Seconds 3
}
