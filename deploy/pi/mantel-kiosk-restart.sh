#!/bin/sh
# Restarts the wall's browser. Run by the mantel-screen service when the wall page has gone silent
# (src/kiosk-watchdog.ts), or by hand from the desktop session. Install as ~/bin/mantel-kiosk-restart.sh.
#
# It stops only the browser that uses the kiosk's own profile, then starts the kiosk launcher in a unit
# of its own (systemd-run), so the new browser is not a child of mantel-screen: a restart of that
# service (every deploy) must not take the browser down with it.
profile="$HOME/.config/mantel-kiosk"
pkill -TERM -f -- "--user-data-dir=$profile" 2>/dev/null
i=0
while pgrep -f -- "--user-data-dir=$profile" >/dev/null 2>&1 && [ "$i" -lt 10 ]; do sleep 1; i=$((i + 1)); done
pkill -KILL -f -- "--user-data-dir=$profile" 2>/dev/null
# The screen must be lit when the browser starts (found on the Pi, 2026-12-01): started while the screen
# was off, in sleep hours, Chromium came up as an ordinary window with tabs instead of full screen; with
# the screen on, full screen. So turn it on first. The wall page turns it off again within seconds when
# it should be dark. (If Connect's screen sharing holds the screen, this cannot switch it.)
WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}" wlopm --on '*' 2>/dev/null
sleep 2
exec systemd-run --user --collect --quiet --unit="mantel-kiosk-$(date +%s)" \
  --setenv=WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}" "$HOME/bin/mantel-kiosk.sh"
