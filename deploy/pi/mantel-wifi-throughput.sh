#!/bin/bash
# The throughput watchdog (2026-12-08; faster 2026-12-13). Run as root by mantel-wifi-throughput.timer, every minute.
#
# Why: the Pi 5's built-in Wi-Fi chip (brcmfmac) sometimes stalls while still joined: NetworkManager says connected and
# ping works, but bulk transfers crawl (5 MB in 11 to 30 s instead of about 1.6 s), so the wall's apps and viewer fail.
# The reconnect watchdog in the server only acts on a disconnect, so it never sees this. A reboot fixed it every time.
#
# A second kind of stall (2026-12-13): still joined, but nothing at all got through, not even to the router; ssh from
# the Mac timed out too. The old 15-minute download plus 9 minutes of confirming could not act for up to 25 minutes,
# and its "ping fails too, so the internet is down" rule would have called this an outage and done nothing.
#
# What one run does:
#   1. Nothing when off (WT_MODE=off), in the first WT_BOOT_GRACE seconds after boot, or when no Wi-Fi device is
#      connected (being off Wi-Fi is the reconnect watchdog's job).
#   2. Every WT_PROBE_EVERY seconds (15 minutes) downloads WT_BYTES once; fine (within WT_MAX_SECONDS) ends the run.
#      Between downloads it only pings the router (no data used); an answer ends the run.
#   3. Slow, or the router silent: decides whose fault it is. The router answers but WT_PING_HOST does not: the
#      internet is down, not the chip, and nothing is done. The router silent too: the Pi's own link is dead (the
#      router answers the rest of the house), so it carries on. Both answer: the slow-download stall; it carries on.
#   4. Probes WT_CONFIRM more times, WT_CONFIRM_GAP seconds apart (3 x 1 minute: bad for about 3 minutes straight).
#      One fine probe ends the run, and the fault is decided again before acting. Why 3 minutes, not the 9 it was:
#      the 2026-12-08 collapses that cleared by themselves within 3 minutes were Pi Connect screen sharing, not the
#      chip; a stall that lasts 3 minutes now leaves the wall dead, so it is worth a driver reload.
#   5. Confirmed: reloads the Wi-Fi device's driver (at most WT_MAX_RELOADS a day), waits for NetworkManager to rejoin,
#      and probes again, up to WT_AFTER_TRIES times WT_AFTER_GAP apart. Still slow, or not back on Wi-Fi: reboots (at most WT_MAX_REBOOTS a day; a reload that left the
#      Pi off Wi-Fi may always reboot, since the reload cap already bounds that).
#   WT_MODE=watch logs what it would do and does nothing.
# Every probe result that is not fine, and every action, is logged (journalctl -u mantel-wifi-throughput). Actions are
# also kept, with their times, in $STATE_DIRECTORY/actions, which is how the daily caps survive a reboot.
#
# The driver reload runs here, inside a systemd service, never over ssh: over ssh `modprobe -r` cuts the session's own
# link before the reload finishes and leaves the Pi off Wi-Fi (2026-12-08).
set -u

WT_MODE="${WT_MODE:-act}"
WT_URL="${WT_URL:-https://speed.cloudflare.com/__down?bytes=}"
WT_BYTES="${WT_BYTES:-2000000}"
WT_MAX_SECONDS="${WT_MAX_SECONDS:-4}"
WT_TIMEOUT="${WT_TIMEOUT:-20}"
WT_PING_HOST="${WT_PING_HOST:-1.1.1.1}"
WT_CONFIRM="${WT_CONFIRM:-3}"
WT_CONFIRM_GAP="${WT_CONFIRM_GAP:-60}"
WT_PROBE_EVERY="${WT_PROBE_EVERY:-900}"
WT_AFTER_TRIES="${WT_AFTER_TRIES:-3}"
WT_AFTER_GAP="${WT_AFTER_GAP:-60}"
WT_REJOIN_WAIT="${WT_REJOIN_WAIT:-120}"
WT_SETTLE="${WT_SETTLE:-15}"
WT_MAX_RELOADS="${WT_MAX_RELOADS:-3}"
WT_MAX_REBOOTS="${WT_MAX_REBOOTS:-1}"
WT_BOOT_GRACE="${WT_BOOT_GRACE:-600}"
WT_IFACE="${WT_IFACE:-}"
WT_SYS="${WT_SYS:-/sys}"
WT_UPTIME_FILE="${WT_UPTIME_FILE:-/proc/uptime}"
WT_SLEEP="${WT_SLEEP:-sleep}"
STATE="${STATE_DIRECTORY:-/var/lib/mantel-wifi-throughput}"
DAY=86400

log() { echo "wifi-throughput: $*"; }
nap() { "$WT_SLEEP" "$1"; }
is_num() { case "$1" in '' | *[!0-9]*) return 1 ;; esac; }

for v in WT_BYTES WT_TIMEOUT WT_CONFIRM WT_CONFIRM_GAP WT_PROBE_EVERY WT_AFTER_TRIES WT_AFTER_GAP WT_REJOIN_WAIT WT_SETTLE WT_MAX_RELOADS WT_MAX_REBOOTS WT_BOOT_GRACE; do
  is_num "${!v}" || { log "$v is not a whole number; doing nothing"; exit 2; }
done
case "$WT_MAX_SECONDS" in '' | *[!0-9.]*) log "WT_MAX_SECONDS is not a number; doing nothing"; exit 2 ;; esac

case "$WT_MODE" in
  off) exit 0 ;;
  act | watch) ;;
  *) log "WT_MODE must be act, watch or off; doing nothing"; exit 2 ;;
esac

up=$(cut -d. -f1 "$WT_UPTIME_FILE" 2>/dev/null)
if is_num "$up" && [ "$up" -lt "$WT_BOOT_GRACE" ]; then exit 0; fi

# The connected Wi-Fi device, or WT_IFACE when set (it must still be a connected Wi-Fi device).
wifi_dev() {
  nmcli -t -f DEVICE,TYPE,STATE device status 2>/dev/null | while IFS=: read -r d t s; do
    [ "$t" = wifi ] && [ "$s" = connected ] || continue
    [ -z "$WT_IFACE" ] || [ "$d" = "$WT_IFACE" ] || continue
    case "$d" in '' | *[!A-Za-z0-9_.-]*) continue ;; esac
    echo "$d"; break
  done
}

dev=$(wifi_dev)
[ -n "$dev" ] || exit 0

# One timed download. Prints "fine|slow <seconds or reason>".
probe() {
  local out code t size
  out=$(curl -s -o /dev/null -m "$WT_TIMEOUT" -w '%{time_total} %{size_download}' "${WT_URL}${WT_BYTES}" 2>/dev/null)
  code=$?
  t=${out%% *}; size=${out##* }
  if [ "$code" -ne 0 ]; then echo "slow curl-exit-$code"; return; fi
  if ! is_num "$size" || [ "$size" -lt "$WT_BYTES" ]; then echo "slow short-${size:-0}B"; return; fi
  if awk -v t="$t" -v m="$WT_MAX_SECONDS" 'BEGIN { exit !(t + 0 <= m + 0) }'; then echo "fine ${t}s"; else echo "slow ${t}s"; fi
}

mkdir -p "$STATE" 2>/dev/null
now=$(date +%s)
count() { # actions of kind $1 in the last day
  awk -v k="$1" -v since=$((now - DAY)) '$1 == k && $2 + 0 > since { n++ } END { print n + 0 }' "$STATE/actions" 2>/dev/null || echo 0
}
record() { echo "$1 $(date +%s)" >>"$STATE/actions"; }

# The router: the IPv4 default gateway on the Wi-Fi device. Empty when there is none.
gateway() {
  local g
  g=$(ip -4 route show default dev "$1" 2>/dev/null | awk '$1 == "default" && $2 == "via" { print $3; exit }')
  case "$g" in '' | *[!0-9.]*) return ;; esac
  echo "$g"
}
answers() { ping -c 3 -W 2 "$1" >/dev/null 2>&1; }

# Whose fault is a bad probe? Succeeds when it is the Pi's link (act on it), fails when the internet is down.
pi_fault() {
  local gw
  gw=$(gateway "$dev")
  if [ -n "$gw" ] && ! answers "$gw"; then
    log "$dev: the router does not answer either; the Pi's own link is dead"
    return 0
  fi
  if ! answers "$WT_PING_HOST"; then
    log "$dev: ${gw:+the router answers but }no answer from $WT_PING_HOST; the internet is down, not the Wi-Fi chip; nothing done"
    return 1
  fi
  return 0
}

last=$(cat "$STATE/last-probe" 2>/dev/null)
if is_num "$last" && [ $((now - last)) -lt "$WT_PROBE_EVERY" ]; then
  gw=$(gateway "$dev")
  if [ -z "$gw" ] || answers "$gw"; then exit 0; fi
  log "$dev: the router did not answer 3 pings"
else
  echo "$now" >"$STATE/last-probe"
  r=$(probe)
  case "$r" in fine*) exit 0 ;; esac
  log "$dev: ${WT_BYTES} bytes: $r"
fi

pi_fault || exit 0

i=0
while [ "$i" -lt "$WT_CONFIRM" ]; do
  i=$((i + 1))
  nap "$WT_CONFIRM_GAP"
  r=$(probe)
  case "$r" in fine*) log "$dev: probe $((i + 1)) fine ($r); it recovered by itself; nothing done"; exit 0 ;; esac
  log "$dev: probe $((i + 1)) $r"
done
pi_fault || exit 0

# Evidence for the bug report, before anything changes: the chip's flow-control counters, where debugfs shows them.
for c in "$WT_SYS"/kernel/debug/ieee80211/*/counters; do
  [ -r "$c" ] && log "counters: $(grep -E '^(fc_|f2txdata|tx_sderrs)' "$c" 2>/dev/null | tr -s ' \n' ' ')"
done
log "$dev: stalled: still joined, but $((WT_CONFIRM + 1)) checks in a row were bad"

reboot_now() {
  log "$dev: rebooting ($1)"
  if [ "$WT_MODE" = watch ]; then log "watch mode: would reboot"; exit 0; fi
  record reboot
  systemctl reboot
  exit 0
}

reloads=$(count reload)
reboots=$(count reboot)

# The kernel module behind the device, and modules that hold it (brcmfmac_cyw holds brcmfmac); removed holders first.
mod=$(basename "$(readlink -f "$WT_SYS/class/net/$dev/device/driver/module" 2>/dev/null)" 2>/dev/null)
case "$mod" in '' | . | / | *[!A-Za-z0-9_-]*) mod="" ;; esac

if [ -z "$mod" ]; then
  log "$dev: cannot tell which driver runs it; no reload"
elif [ "$reloads" -ge "$WT_MAX_RELOADS" ]; then
  log "$dev: $reloads driver reloads in the last day (cap $WT_MAX_RELOADS); no reload"
else
  holders=""
  for h in "$WT_SYS/module/$mod/holders/"*; do
    [ -e "$h" ] || continue
    hn=$(basename "$h")
    case "$hn" in *[!A-Za-z0-9_-]*) continue ;; esac
    holders="$holders $hn"
  done
  log "$dev: reloading driver $mod${holders:+ (and$holders)}"
  if [ "$WT_MODE" = watch ]; then log "watch mode: would reload $mod"; exit 0; fi
  record reload
  for h in $holders; do modprobe -r "$h"; done
  modprobe -r "$mod"
  nap 3
  modprobe "$mod"
  for h in $holders; do modprobe "$h"; done
  waited=0
  back=""
  while [ "$waited" -lt "$WT_REJOIN_WAIT" ]; do
    nap 5; waited=$((waited + 5))
    back=$(wifi_dev)
    [ -n "$back" ] && break
  done
  if [ -z "$back" ]; then
    reboot_now "not back on Wi-Fi ${WT_REJOIN_WAIT}s after the reload"
  fi
  dev="$back"
  nap "$WT_SETTLE"
  j=0
  while [ "$j" -lt "$WT_AFTER_TRIES" ]; do
    [ "$j" -eq 0 ] || nap "$WT_AFTER_GAP"
    j=$((j + 1))
    r=$(probe)
    case "$r" in fine*) log "$dev: back to normal after the reload ($r)"; exit 0 ;; esac
    log "$dev: after the reload, probe $j $r"
  done
  log "$dev: still slow after the reload"
fi

if [ "$reboots" -ge "$WT_MAX_REBOOTS" ]; then
  log "$dev: $reboots reboots in the last day (cap $WT_MAX_REBOOTS); nothing more done"
  exit 0
fi
reboot_now "the stall outlasted the reload"
