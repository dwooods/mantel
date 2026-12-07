#!/bin/sh
# Opens the screensaver full screen. Waits for the local server first, so a slow boot
# does not leave the browser on an error page. Install as ~/bin/mantel-kiosk.sh.
# --disable-pinch and --overscroll-history-navigation=0 stop a touch screen zooming or swiping back.
# --autoplay-policy=no-user-gesture-required lets the doorbell chime play with no touch since the page loaded
# (David, 2026-12-07); the wall page has no other sound of its own.
#
# Measuring the wall (src/measure-drive.ts): only while the flag file below exists (sudo creates it),
# Chromium opens its remote-debugging port so a script on this Pi can drive the wall. Chromium binds
# that port to 127.0.0.1 only; nothing else on the network can reach it. Remove the flag and reboot to close it.
until curl -sf http://127.0.0.1:8787/api/media >/dev/null; do sleep 1; done
debug=""
[ -e /var/lib/mantel-screensaver/measure/port ] && debug="--remote-debugging-port=9222"
exec chromium --kiosk --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --disable-pinch --overscroll-history-navigation=0 --autoplay-policy=no-user-gesture-required $debug \
  --password-store=basic --user-data-dir="$HOME/.config/mantel-kiosk" http://127.0.0.1:8787
