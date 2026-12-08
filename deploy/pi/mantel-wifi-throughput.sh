#!/bin/bash
# The throughput watchdog (2026-12-08). Run as root by mantel-wifi-throughput.timer, every 15 minutes.
#
# Why: the Pi 5's built-in Wi-Fi chip (brcmfmac) sometimes stalls while still joined: NetworkManager says connected and
# ping works, but bulk transfers crawl (5 MB in 11 to 30 s instead of about 1.6 s), so the wall's apps and viewer fail.
# The reconnect watchdog in the server only acts on a disconnect, so it never sees this. A reboot fixed it every time.
#
# What one run does:
#   1. Nothing when off (WT_MODE=off), in the first WT_BOOT_GRACE seconds after boot, or when no Wi-Fi device is
#      connected (being off Wi-Fi is the reconnect watchdog's job).
#   2. Downloads WT_BYTES once. Fine (finished within WT_MAX_SECONDS) ends the run.
#   3. Slow: pings WT_PING_HOST. No answer means the internet itself is down, not the chip: nothing is done.
#   4. Probes WT_CONFIRM more times, WT_CONFIRM_GAP seconds apart (3 x 3 minutes: slow for 9 minutes straight). One fine
#      probe ends the run. Why so long: at the wall (2026-12-08) opening a video app dropped a 2 MB download from 0.7 s
#      to 21 to 30 s, and it came back by itself about 3 minutes later. Only a stall that outlasts that is acted on.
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
WT_CONFIRM_GAP="${WT_CONFIRM_GAP:-180}"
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

for v in WT_BYTES WT_TIMEOUT WT_CONFIRM WT_CONFIRM_GAP WT_AFTER_TRIES WT_AFTER_GAP WT_REJOIN_WAIT WT_SETTLE WT_MAX_RELOADS WT_MAX_REBOOTS WT_BOOT_GRACE; do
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

r=$(probe)
case "$r" in fine*) exit 0 ;; esac
log "$dev: ${WT_BYTES} bytes: $r"

if ! ping -c 3 -W 2 "$WT_PING_HOST" >/dev/null 2>&1; then
  log "$dev: no answer from $WT_PING_HOST either; the internet is down, not the Wi-Fi chip; nothing done"
  exit 0
fi

i=0
while [ "$i" -lt "$WT_CONFIRM" ]; do
  i=$((i + 1))
  nap "$WT_CONFIRM_GAP"
  r=$(probe)
  case "$r" in fine*) log "$dev: probe $((i + 1)) fine ($r); it recovered by itself; nothing done"; exit 0 ;; esac
  log "$dev: probe $((i + 1)) $r"
done

# Evidence for the bug report, before anything changes: the chip's flow-control counters, where debugfs shows them.
for c in "$WT_SYS"/kernel/debug/ieee80211/*/counters; do
  [ -r "$c" ] && log "counters: $(grep -E '^(fc_|f2txdata|tx_sderrs)' "$c" 2>/dev/null | tr -s ' \n' ' ')"
done
log "$dev: stalled: connected and answering ping, but $((WT_CONFIRM + 1)) downloads were slow"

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
