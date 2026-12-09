# Quiets Windows for a wall that nobody sits at (David, 2026-12-09). Two parts, because some settings belong to the
# machine and some to the wall's account:
#
#   In an ADMINISTRATOR PowerShell:       powershell -ExecutionPolicy Bypass -File deploy\windows\windows-settings.ps1 -Scope Machine -DryRun
#   Signed in AS THE WALL'S ACCOUNT:      powershell -ExecutionPolicy Bypass -File deploy\windows\windows-settings.ps1 -Scope User -DryRun
#
# -DryRun prints each setting and its current value and changes nothing. Every setting is a registry value; to undo
# one, delete that value (or set it back to the "now" value the dry run printed).
param(
  [Parameter(Mandatory = $true)][ValidateSet('Machine', 'User')][string]$Scope,
  # Windows Update may restart the PC only outside these hours (at most 18 hours apart).
  [ValidateRange(0, 23)][int]$ActiveFrom = 6,
  [ValidateRange(0, 23)][int]$ActiveTo = 23,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'

function Set-Value([string]$key, [string]$name, [int]$value, [string]$why) {
  $now = (Get-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue).$name
  if ($null -eq $now) { $now = '(not set)' }
  if ($DryRun) { Write-Host "would set ${key}\$name = $value (now $now): $why"; return }
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  New-ItemProperty -Path $key -Name $name -PropertyType DWord -Value $value -Force | Out-Null
  Write-Host "set ${key}\$name = $value (was $now): $why"
}

if ($Scope -eq 'Machine') {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin -and -not $DryRun) { throw 'The Machine part needs an administrator PowerShell.' }
  if ((($ActiveTo - $ActiveFrom + 24) % 24) -gt 18) { throw 'Active hours can be at most 18 hours apart.' }
  Set-Value 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\EdgeUI' 'AllowEdgeSwipe' 0 'a swipe in from the edge does not open Action Center or Task View over the wall'
  Set-Value 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' 'ActiveHoursStart' $ActiveFrom 'no update restart from this hour'
  Set-Value 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' 'ActiveHoursEnd' $ActiveTo 'to this hour'
  Set-Value 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' 'NoAutoRebootWithLoggedOnUsers' 1 'no forced update restart while the wall is signed in (Windows Home may ignore this)'
  Set-Value 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\System' 'DisableLockScreenAppNotifications' 1 'no app notices on the lock screen'
} else {
  Set-Value 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications' 'ToastEnabled' 0 'no notification pop-ups over the wall'
  Set-Value 'HKCU:\Software\Microsoft\Windows\CurrentVersion\UserProfileEngagement' 'ScoobeSystemSettingEnabled' 0 "no 'Let's finish setting up your device' screen"
  $cdm = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager'
  Set-Value $cdm 'SubscribedContent-310093Enabled' 0 "no 'Windows welcome experience' after updates"
  Set-Value $cdm 'SubscribedContent-338389Enabled' 0 'no tips and suggestions'
  Set-Value $cdm 'SubscribedContent-338388Enabled' 0 'no suggestions in Start'
  Set-Value $cdm 'SystemPaneSuggestionsEnabled' 0 'no suggested apps'
  Set-Value $cdm 'SoftLandingEnabled' 0 'no tips about Windows'
  Set-Value 'HKCU:\Software\Microsoft\TabletTip\1.7' 'EnableDesktopModeAutoInvoke' 1 'the touch keyboard comes up by itself when a text box is touched (not in tablet mode)'
  Set-Value 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\AutoplayHandlers' 'DisableAutoplay' 1 'no AutoPlay window over the wall when a USB stick goes in (the wall has its own picker)'
  Set-Value 'HKCU:\Control Panel\Desktop' 'ScreenSaveActive' 0 'no Windows screen saver (Mantel has its own)'
}
if ($DryRun) { Write-Host 'Dry run: nothing was changed.' } else { Write-Host 'Done. Sign out and back in (or restart) for all of it to take effect.' }
