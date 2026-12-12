#!/bin/bash
# The CPU log (2026-12-12). Run by mantel-cpu-log.service; it only reads and writes its own log, it never acts.
#
# Why: the Pi 5 has no H.264 hardware decode, so video in the viewer (Plex at 480p) runs its renderer at about 130 %
# of a core with load near 4.5, and a Pi Connect screen share (wayvnc) adds its own load and looks choppy on the far
# end even when the wall itself is smooth. Without a record, "it was slow at 7 PM" cannot be told apart from "the
# screen share was slow". This keeps one line per sample so a slow moment can be looked up afterwards.
#
# Every CL_INTERVAL seconds it appends one line to $CL_DIR/cpu.log:
#   2026-12-12T07:15:30-0800 cpu=78% load=4.52,3.10,2.01 temp=71.2C freq=2400MHz throttled=0x0 memavail=1234MB
#     vnc=0.0% top=chromium[renderer,mantel-viewer]:133.0% chromium[gpu-process,mantel-viewer]:40.1% ...
# - cpu: the whole machine's busy share over the interval (100 % = all four cores busy).
# - per process: share of ONE core over the interval, as top shows it (a renderer can pass 100 %).
# - vnc: wayvnc's share (Pi Connect screen share). It stays resident while idle, so near 0 % means nobody is watching.
# - Chromium processes are named by --type (browser when none) and by their profile folder (--user-data-dir), looked
#   up through the parent processes when the child's own command line does not carry it.
# The file rotates at CL_MAX_BYTES, keeping CL_KEEP old files (defaults: 5 MB and 4, about three weeks at 30 s).
#
# `mantel-cpu-log summary [hours]` prints a short report of the last hours (default 24) from the log files.
set -u

CL_INTERVAL="${CL_INTERVAL:-30}"
CL_TOP="${CL_TOP:-5}"
CL_DIR="${CL_DIR:-${LOGS_DIRECTORY:-/var/log/mantel-cpu}}"
CL_MAX_BYTES="${CL_MAX_BYTES:-5000000}"
CL_KEEP="${CL_KEEP:-4}"
CL_PROC="${CL_PROC:-/proc}"
CL_SYS="${CL_SYS:-/sys}"
CL_SLEEP="${CL_SLEEP:-sleep}"
CL_SAMPLES="${CL_SAMPLES:-0}" # 0 = run until stopped; tests set a count
CL_NOW="${CL_NOW:-}"          # tests: a fixed timestamp
LOG="$CL_DIR/cpu.log"

say() { echo "cpu-log: $*" >&2; }
is_num() { case "$1" in '' | *[!0-9]*) return 1 ;; esac; }

# --- summary ---------------------------------------------------------------------------------------------------------
summary() {
  local hours="${1:-24}" cutoff files=()
  is_num "$hours" || { say "hours must be a whole number"; return 2; }
  cutoff="${CL_SINCE:-$(date -d "-$hours hours" +%Y-%m-%dT%H:%M:%S%z)}"
  local i
  for ((i = CL_KEEP; i >= 1; i--)); do [ -f "$LOG.$i" ] && files+=("$LOG.$i"); done
  [ -f "$LOG" ] && files+=("$LOG")
  [ "${#files[@]}" -gt 0 ] || { echo "No CPU log yet in $CL_DIR."; return 0; }
  awk -v cutoff="$cutoff" -v hours="$hours" -v step="$CL_INTERVAL" '
    $1 < cutoff { next }
    {
      n++
      if (first == "") first = $1
      last = $1
      for (i = 2; i <= NF; i++) {
        if ($i ~ /^cpu=/) { v = substr($i, 5) + 0; sum += v; if (v > max) { max = v; maxat = $1 }; if (v >= 80) hot++ }
        else if ($i ~ /^load=/) { split(substr($i, 6), l, ","); if (l[1] + 0 > maxload) { maxload = l[1] + 0; loadat = $1 } }
        else if ($i ~ /^temp=/) { t = substr($i, 6) + 0; if (t > maxtemp) maxtemp = t }
        else if ($i ~ /^throttled=/) { th = substr($i, 11); if (th != "0x0" && th != "?") { thr++; lastthr = th } }
        else if ($i ~ /^vnc=/) { if (substr($i, 5) + 0 >= 2) vnc++ }
        else if ($i ~ /^top=/ || inTop) {
          e = $i; if (e ~ /^top=/) { e = substr(e, 5); inTop = 1 }
          p = match(e, /:[0-9.]+%$/)
          if (p) { name = substr(e, 1, p - 1); share[name] += substr(e, p + 1) + 0 }
        }
      }
      inTop = 0
    }
    END {
      if (n == 0) { print "No samples in the last " hours " h."; exit }
      printf "Last %s h: %d samples, %s to %s\n", hours, n, first, last
      printf "CPU (all cores): average %.0f%%, peak %.0f%% at %s\n", sum / n, max, maxat
      printf "At or above 80%%: about %d min\n", hot * step / 60
      printf "Peak load (1 min): %.2f at %s\n", maxload, loadat
      if (maxtemp > 0) printf "Hottest: %.1f C\n", maxtemp; else print "Hottest: unknown"
      if (thr) printf "THROTTLED in %d samples (last flags %s)\n", thr, lastthr; else print "Throttled: never"
      printf "Screen share (wayvnc above 2%%): about %d min\n", vnc * step / 60
      print "Busiest processes (average share of one core over the period, top lists only):"
      for (k in share) printf "  %7.1f%%  %s\n", share[k] / n, k | "sort -rn | head -8"
    }' "${files[@]}"
}

if [ "${1:-}" = summary ]; then
  summary "${2:-24}"
  exit $?
fi

for v in CL_INTERVAL CL_TOP CL_MAX_BYTES CL_KEEP CL_SAMPLES; do
  is_num "${!v}" || { say "$v is not a whole number; not logging"; exit 2; }
done
[ "$CL_INTERVAL" -ge 1 ] || { say "CL_INTERVAL must be at least 1"; exit 2; }
mkdir -p "$CL_DIR" || { say "cannot create $CL_DIR"; exit 1; }

NCPU=$(grep -c '^cpu[0-9]' "$CL_PROC/stat")
[ "$NCPU" -ge 1 ] 2>/dev/null || NCPU=1

# One snapshot: line 1 "total idle" (jiffies, all CPUs), then "pid ppid ticks" for every process.
# The comm field may hold spaces and parentheses, so fields are counted from the last ") ".
snap() {
  awk '/^cpu /{ t = 0; for (i = 2; i <= 9; i++) t += $i; print t, $5 + $6; exit }' "$CL_PROC/stat"
  cat "$CL_PROC"/[0-9]*/stat 2>/dev/null | awk '{
    pid = $1; s = $0; sub(/^.*\) /, "", s); split(s, f, " ")
    print pid, f[2], f[12] + f[13]
  }'
}

cmdline() { tr '\0' ' ' < "$CL_PROC/$1/cmdline" 2>/dev/null; }
ppid_of() { awk '{ s = $0; sub(/^.*\) /, "", s); split(s, f, " "); print f[2] }' "$CL_PROC/$1/stat" 2>/dev/null; }

# A short, space-free name for a process.
label() {
  local pid="$1" comm cmd type dir p i
  comm=$(cat "$CL_PROC/$pid/comm" 2>/dev/null) || comm="?"
  cmd=$(cmdline "$pid")
  case "$comm" in
    *chrom*)
      type=$(sed -n 's/.*--type=\([^ ]*\).*/\1/p' <<<"$cmd")
      [ -n "$type" ] || type=browser
      dir=$(sed -n 's/.*--user-data-dir=\([^ ]*\).*/\1/p' <<<"$cmd")
      p="$pid"
      for ((i = 0; i < 6; i++)); do
        [ -z "$dir" ] || break
        p=$(ppid_of "$p")
        is_num "$p" && [ "$p" -gt 1 ] || break
        dir=$(sed -n 's/.*--user-data-dir=\([^ ]*\).*/\1/p' <<<"$(cmdline "$p")")
      done
      dir="${dir%/}"
      comm="chromium[$type${dir:+,${dir##*/}}]"
      ;;
  esac
  printf '%s' "$comm" | tr -c 'A-Za-z0-9._,:[]+-' '_'
}

rotate() {
  local size i
  size=$(stat -c %s "$LOG" 2>/dev/null) || return 0
  [ "$size" -ge "$CL_MAX_BYTES" ] || return 0
  for ((i = CL_KEEP; i >= 2; i--)); do [ -f "$LOG.$((i - 1))" ] && mv -f "$LOG.$((i - 1))" "$LOG.$i"; done
  if [ "$CL_KEEP" -ge 1 ]; then mv -f "$LOG" "$LOG.1"; else : >"$LOG"; fi
}

readfile() { local v; v=$(cat "$1" 2>/dev/null) && printf '%s' "$v"; }

machine() {
  local temp freq thr mem load
  read -r l1 l5 l15 _ <"$CL_PROC/loadavg" 2>/dev/null || { l1='?'; l5='?'; l15='?'; }
  load="$l1,$l5,$l15"
  temp=$(readfile "$CL_SYS/class/thermal/thermal_zone0/temp")
  if is_num "$temp"; then temp=$(awk -v t="$temp" 'BEGIN { printf "%.1fC", t / 1000 }'); else temp='?'; fi
  freq=$(readfile "$CL_SYS/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq")
  if is_num "$freq"; then freq="$((freq / 1000))MHz"; else freq='?'; fi
  thr=$(vcgencmd get_throttled 2>/dev/null | sed -n 's/^throttled=//p')
  [ -n "$thr" ] || thr='?'
  mem=$(awk '/^MemAvailable:/{ printf "%dMB", $2 / 1024 }' "$CL_PROC/meminfo" 2>/dev/null)
  [ -n "$mem" ] || mem='?'
  printf 'load=%s temp=%s freq=%s throttled=%s memavail=%s' "$load" "$temp" "$freq" "$thr" "$mem"
}

say "logging every ${CL_INTERVAL}s to $LOG"
prev=$(snap)
count=0
while :; do
  "$CL_SLEEP" "$CL_INTERVAL"
  cur=$(snap)
  # Deltas: machine busy %, then each process's share of one core, highest first.
  deltas=$(awk -v ncpu="$NCPU" '
    NR == FNR { if (FNR == 1) { t0 = $1; i0 = $2 } else old[$1] = $3; next }
    FNR == 1 { dt = $1 - t0; di = $2 - i0; if (dt <= 0) dt = 1; printf "MACHINE %.0f\n", 100 * (dt - di) / dt; next }
    ($1 in old) { d = $3 - old[$1]; if (d > 0) printf "%s %.1f\n", $1, 100 * d * ncpu / dt }
  ' <(printf '%s\n' "$prev") <(printf '%s\n' "$cur") | sort -k2,2 -rn)
  busy=$(awk '$1 == "MACHINE" { print $2 }' <<<"$deltas")
  vnc=0
  top=""
  n=0
  while read -r pid pct; do
    [ "$pid" = MACHINE ] && continue
    comm=$(cat "$CL_PROC/$pid/comm" 2>/dev/null) || continue
    if [ "$comm" = wayvnc ]; then vnc=$(awk -v a="$vnc" -v b="$pct" 'BEGIN { print a + b }'); fi
    if [ "$n" -lt "$CL_TOP" ]; then
      top+="${top:+ }$(label "$pid"):$pct%"
      n=$((n + 1))
    fi
  done <<<"$deltas"
  if [ -n "$CL_NOW" ]; then now="$CL_NOW"; else printf -v now '%(%Y-%m-%dT%H:%M:%S%z)T' -1; fi
  printf '%s cpu=%s%% %s vnc=%.1f%% top=%s\n' "$now" "${busy:-?}" "$(machine)" "$vnc" "${top:-none}" >>"$LOG"
  rotate
  prev="$cur"
  count=$((count + 1))
  if [ "$CL_SAMPLES" -gt 0 ] && [ "$count" -ge "$CL_SAMPLES" ]; then break; fi
done
