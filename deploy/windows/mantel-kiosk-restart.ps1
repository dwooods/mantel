# Restarts the wall's Chrome on the Windows wall (David, 2026-12-09), in place of the Pi's mantel-kiosk-restart.sh.
# Run by the screen service when the wall page has gone silent (src/kiosk-watchdog.ts; MANTEL_KIOSK_RESTART points
# here), or by hand.
#
# It ends only the Chrome that uses the kiosk's own profile, then starts the "Mantel Kiosk" task again, so the new
# Chrome is not a child of the screen service: a restart of that service must not take the wall down with it.
$ErrorActionPreference = 'Continue'
$marker = 'Mantel\mantel-kiosk'
function Kiosk { Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($marker) } }

# Ask the browser process (the one with no --type=) to close; Chrome closes its own helpers.
Kiosk | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { taskkill /PID $_.ProcessId /T | Out-Null }
for ($i = 0; $i -lt 10 -and (Kiosk); $i++) { Start-Sleep -Seconds 1 }
Kiosk | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }

Start-ScheduledTask -TaskName 'Mantel Kiosk'
