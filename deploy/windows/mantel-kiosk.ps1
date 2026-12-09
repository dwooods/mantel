# Opens the wall full screen in Chrome on the Windows wall (David, 2026-12-09), in place of the Pi's mantel-kiosk.sh.
# Run by the "Mantel Kiosk" logon task (install-mantel.ps1) and by mantel-kiosk-restart.ps1. Waits for the local
# server first, so a slow boot does not leave Chrome on an error page, then starts Chrome and ends.
# --disable-pinch and --overscroll-history-navigation=0 stop a touch screen zooming or swiping back.
# --autoplay-policy=no-user-gesture-required lets the doorbell chime and timer alarm play with no touch since load.
# The kiosk has its own profile folder, never the viewer's or anyone's everyday Chrome.
$ErrorActionPreference = 'Stop'
$url = 'http://127.0.0.1:8787'
$profileDir = Join-Path $env:LOCALAPPDATA 'Mantel\mantel-kiosk'

$chrome = $env:MANTEL_CHROME
if (-not $chrome) {
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ($base -and (Test-Path (Join-Path $base 'Google\Chrome\Application\chrome.exe'))) { $chrome = Join-Path $base 'Google\Chrome\Application\chrome.exe'; break }
  }
}
if (-not $chrome) { throw 'Chrome is not installed' }

while ($true) {
  try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "$url/api/media" | Out-Null
    break
  } catch {
    Start-Sleep -Seconds 1
  }
}

Start-Process -FilePath $chrome -ArgumentList @(
  '--kiosk', '--noerrdialogs', '--disable-infobars', '--disable-session-crashed-bubble', '--hide-crash-restore-bubble',
  '--disable-pinch', '--overscroll-history-navigation=0', '--autoplay-policy=no-user-gesture-required',
  '--no-first-run', '--no-default-browser-check', '--disable-features=Translate',
  "--user-data-dir=`"$profileDir`"", $url
)
