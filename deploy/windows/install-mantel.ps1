# Sets the Windows wall up to run Mantel (David, 2026-12-09), in place of the Pi's systemd units. Run once, and again
# after changing anything here, in an ADMINISTRATOR PowerShell from the checkout:
#
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install-mantel.ps1 -WallUser <the wall's account> -DryRun
#
# -DryRun prints every change and makes none. Without it, it:
#   1. makes C:\ProgramData\Mantel (photos, logs) and, if missing, mantel.env from mantel.env.example, readable only by
#      the wall's account, SYSTEM and Administrators (it will hold the Access service token);
#   2. registers three tasks that start when the wall's account signs in: "Mantel Server" (dist\server.js),
#      "Mantel Screen" (dist\screen-cli.js) and "Mantel Kiosk" (Chrome full screen). They run in that account's own
#      session, which the screen helper needs to switch the screen and see touches;
#   3. allows phone uploads in on -UploadPort, from private networks only, for node.exe only;
#   4. stops Windows itself turning the screen off, sleeping, or locking on wake (Mantel switches the screen).
# It does not set up automatic sign-in: that is Sysinternals Autologon, run by hand (docs/windows.md).
param(
  [Parameter(Mandatory = $true)][string]$WallUser,
  [int]$UploadPort = 8789,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$data = Join-Path $env:ProgramData 'Mantel'
$envFile = Join-Path $data 'mantel.env'

function Step([string]$what, [scriptblock]$do) {
  if ($DryRun) { Write-Host "would: $what" } else { Write-Host "doing: $what"; & $do }
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin -and -not $DryRun) { throw 'Run this in an administrator PowerShell (or add -DryRun to only look).' }
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'node.exe is not on the PATH: install Node.js 22 LTS first (docs/windows.md).' }
if (-not (Test-Path (Join-Path $root 'dist\server.js'))) { throw 'dist\server.js is missing: run npm ci and npm run build in the checkout first.' }

# 1. Folders and the settings file.
Step "make $data, $data\photos and $data\logs" { New-Item -ItemType Directory -Force -Path $data, (Join-Path $data 'photos'), (Join-Path $data 'logs') | Out-Null }
if (-not (Test-Path $envFile)) {
  Step "copy mantel.env.example to $envFile" { Copy-Item (Join-Path $PSScriptRoot 'mantel.env.example') $envFile }
}
Step "let $WallUser change files under $data (photos, logs, on-screen settings)" {
  icacls $data /grant "${WallUser}:(OI)(CI)M" | Out-Null
}
Step "limit $envFile to $WallUser, SYSTEM and Administrators" {
  icacls $envFile /inheritance:r /grant:r "${WallUser}:(R)" 'SYSTEM:(F)' '*S-1-5-32-544:(F)' | Out-Null
}

# 2. The logon tasks.
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$tasks = @(
  @{ Name = 'Mantel Server'; File = 'run-logged.ps1'; Args = '-Name server -Script dist\server.js'; Delay = 'PT0S' },
  @{ Name = 'Mantel Screen'; File = 'run-logged.ps1'; Args = '-Name screen -Script dist\screen-cli.js'; Delay = 'PT5S' },
  @{ Name = 'Mantel Kiosk'; File = 'mantel-kiosk.ps1'; Args = ''; Delay = 'PT10S' }
)
foreach ($t in $tasks) {
  $arg = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot $t.File)`" $($t.Args)".Trim()
  Step "register task '$($t.Name)': at $WallUser's sign-in, $ps $arg" {
    $action = New-ScheduledTaskAction -Execute $ps -Argument $arg -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $WallUser
    $trigger.Delay = $t.Delay
    $principal = New-ScheduledTaskPrincipal -UserId $WallUser -LogonType Interactive -RunLevel Limited
    # No time limit, start on battery, and start again if it fails (run-logged.ps1 already restarts Node itself).
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $t.Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  }
}

# 3. Phone uploads, private networks only.
Step "allow TCP $UploadPort in to $node on private networks (rule 'Mantel phone uploads')" {
  Get-NetFirewallRule -DisplayName 'Mantel phone uploads' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'Mantel phone uploads' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $UploadPort -Program $node -Profile Private | Out-Null
}
$public = Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public'
if ($public) { Write-Warning "This network is set to Public, so phone uploads stay blocked. Set it to Private in Settings > Network & Internet > (the network) > Network profile." }

# 4. Windows leaves the screen to Mantel.
Step 'never turn the screen off, sleep or hibernate on mains power; no sign-in on wake' {
  powercfg /change monitor-timeout-ac 0
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  powercfg /setacvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0
  powercfg /setactive SCHEME_CURRENT
}

Write-Host ''
if ($DryRun) { Write-Host 'Dry run: nothing was changed.' } else { Write-Host "Done. Fill in $envFile, then sign out and back in as $WallUser (or restart)." }
