#!/usr/bin/env bash
# Measuring the wall, from the Mac (run inside the repo):  npm run measure -- <step>
#
#   on          flags "on" and "port", installs the kiosk script, reboots the Pi
#   drive [N]   N scripted runs (default 3); every write from the wall is refused meanwhile
#   port-off    closes the debugging port (reboots the Pi); the page keeps recording
#   memory [H]  samples memory every second for H hours (default 24), in the background
#   status      what is switched on, and the last memory sample
#   fetch       copies the results to measure-results/<time>/ on this Mac (git-ignored)
#   report [D]  pass or fail for the results in D (default: the newest)
#   off         switches everything off, stops the sampler; reboots if the port was open
#
# The flags live in the Pi service's own folder and only sudo can create them; the page cannot.
# The sampler is found with '[m]easure-memory': a plain name would also match the ssh command that looks
# for it, which carries the name in its own command line.
set -euo pipefail

host="${MANTEL_PI_HOST:-pi}"
case "$host" in
  -* | *[!A-Za-z0-9._@-]*) echo "measure: MANTEL_PI_HOST is not a host name" >&2; exit 64 ;;
esac
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
grep -q '"name": "mantel"' package.json || { echo "measure: $root is not the Mantel repo" >&2; exit 1; }

M=/var/lib/mantel-screensaver/measure
DROPIN=/etc/systemd/system/mantel-screensaver.service.d/measure.conf
step="${1:-}"
arg="${2:-}"

number() { [[ "$1" =~ ^[0-9]+$ ]] && (( $1 >= $2 && $1 <= $3 )); }

case "$step" in
  on)
    scp -q deploy/pi/mantel-kiosk.sh "$host:/tmp/mantel-kiosk.sh"
    ssh -t "$host" "set -e
      test -f /opt/mantel/dist/measure-drive.js || { echo 'measure: deploy this branch first (npm run deploy:pi)'; exit 1; }
      mkdir -p ~/bin
      [ -f ~/bin/mantel-kiosk.sh ] && cp ~/bin/mantel-kiosk.sh ~/bin/mantel-kiosk.sh.before-measure
      install -m 755 /tmp/mantel-kiosk.sh ~/bin/mantel-kiosk.sh && rm /tmp/mantel-kiosk.sh
      sudo install -d -o mantel -g mantel -m 755 $M
      sudo mkdir -p $(dirname $DROPIN)
      printf '[Service]\nEnvironment=MANTEL_MEASURE_DIR=$M\n' | sudo tee $DROPIN >/dev/null
      sudo touch $M/on $M/port
      sudo systemctl daemon-reload
      echo 'measure: on. Rebooting the Pi; wait for the wall, then: npm run measure -- drive 3'
      sudo reboot"
    ;;
  drive)
    # The driver runs here on the Mac: the Pi's Node has no built-in WebSocket. It reaches Chromium's
    # port through an ssh tunnel that listens only on this Mac's own address.
    runs="${arg:-3}"
    number "$runs" 1 20 || { echo "measure: drive takes a number of runs from 1 to 20" >&2; exit 64; }
    npm run -s build
    ssh -t "$host" "sudo touch $M/drive" || exit 1
    tunnel=""
    trap '[ -n "$tunnel" ] && kill "$tunnel" 2>/dev/null; ssh -t "$host" "sudo rm -f $M/drive" && echo "measure: writes allowed again"' EXIT
    ssh -N -L 127.0.0.1:19222:127.0.0.1:9222 "$host" &
    tunnel=$!
    for _ in $(seq 1 20); do curl -sf http://127.0.0.1:19222/json/version >/dev/null && break; sleep 0.5; done
    curl -sf http://127.0.0.1:19222/json/version >/dev/null || { echo "measure: cannot reach Chromium's port; is the port flag on and the Pi rebooted? (npm run measure -- status)" >&2; exit 1; }
    sleep 3
    node dist/measure-drive.js --runs "$runs" --port 19222
    ;;
  port-off)
    ssh -t "$host" "sudo rm -f $M/port $M/drive && echo 'measure: port closed. Rebooting; then: npm run measure -- memory 24' && sudo reboot"
    ;;
  memory)
    hours="${arg:-24}"
    number "$hours" 1 72 || { echo "measure: memory takes a number of hours from 1 to 72" >&2; exit 64; }
    # The file name is quoted in two pieces: the Pi's shell removes the quotes when it runs the line, but its own
    # command line keeps them, so the pgrep below cannot match the shell it runs in (2026-11-21).
    ssh "$host" "set -e
      mkdir -p ~/mantel-measure
      if pgrep -f '[m]easure-memory' >/dev/null; then echo 'measure: the sampler is already running'; exit 0; fi
      nohup setsid node /opt/mantel/dist/measure-\"memory\".js --hours $hours --out ~/mantel-measure/memory.csv > ~/mantel-measure/memory.log 2>&1 < /dev/null &
      sleep 3
      tail -n 1 ~/mantel-measure/memory.csv"
    ;;
  status)
    ssh "$host" "echo flags: \$(ls $M 2>/dev/null | grep -E '^(on|port|drive)\$' | tr '\n' ' '); pgrep -af '[m]easure-memory' || echo 'sampler: not running'; tail -n 1 ~/mantel-measure/memory.csv 2>/dev/null || true"
    ;;
  fetch)
    dest="${MANTEL_MEASURE_RESULTS:-measure-results}/$(date +%Y-%m-%d-%H%M)"
    mkdir -p "$dest"
    scp -q "$host:$M/page-*.jsonl" "$dest/" 2>/dev/null || echo "measure: no page results on the Pi"
    scp -q "$host:~/mantel-measure/memory.csv" "$dest/" 2>/dev/null || echo "measure: no memory results on the Pi"
    # Service start times: the report excuses the slow first page load after a start. Readable without sudo.
    ssh "$host" "journalctl -u mantel-screensaver -o short-unix --since '-3 days' --no-pager | grep ' Started ' || true" > "$dest/starts.txt" 2>/dev/null \
      || { rm -f "$dest/starts.txt"; echo "measure: could not read service start times; freezes just after a start will count" >&2; }
    # The kernel log needs sudo, and the Pi asks for its password. Nothing from ssh -t may go into a file:
    # ssh -t puts the prompt on stdout, so the prompt became oom.txt and counted as a kill (2026-11-21).
    # The Pi writes the file itself, the prompt stays on the terminal, and the file is copied back.
    oom_cmd="sudo sh -c 'rm -f /tmp/mantel-k.log /tmp/mantel-oom.txt; journalctl -k --since \"-3 days\" --no-pager > /tmp/mantel-k.log || exit 2; grep -iE \"out of memory|oom-kill\" /tmp/mantel-k.log > /tmp/mantel-oom.txt; [ \$? -le 1 ]'"
    if ssh -t "$host" "$oom_cmd" && scp -q "$host:/tmp/mantel-oom.txt" "$dest/oom.txt"; then
      echo "measure: out-of-memory check done"
    else
      rm -f "$dest/oom.txt"
      echo "measure: the out-of-memory check failed (wrong sudo password, or the Pi was unreachable); the report will say 'not checked'. Fetch again to retry." >&2
      echo "measure: results in $dest"
      exit 1
    fi
    echo "measure: results in $dest"
    ;;
  report)
    dir="${arg:-$(ls -d "${MANTEL_MEASURE_RESULTS:-measure-results}"/*/ 2>/dev/null | sort | tail -n 1)}"
    [ -n "$dir" ] && [ -d "$dir" ] || { echo "measure: no results; run fetch first" >&2; exit 1; }
    npm run -s build
    node dist/measure-report.js "$dir"
    ;;
  off)
    ssh -t "$host" "set -e
      pkill -f '[m]easure-memory' || true
      had_port=0; [ -e $M/port ] && had_port=1
      sudo rm -f $M/on $M/port $M/drive $DROPIN
      sudo systemctl daemon-reload
      if [ \$had_port = 1 ]; then echo 'measure: off. Rebooting to close the port'; sudo reboot; else sudo systemctl restart mantel-screensaver.service; echo 'measure: off'; fi"
    ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 64
    ;;
esac
