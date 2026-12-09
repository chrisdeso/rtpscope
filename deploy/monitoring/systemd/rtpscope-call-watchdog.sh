#!/usr/bin/env bash
# rtpscope-call-watchdog --> restart the call server when /health stops answering.
# Restart=always covers a crash; this covers a process that is alive but stuck (hung event loop).
# install.sh puts it in /usr/local/sbin, the .timer runs it every minute
set -uo pipefail

UNIT=rtpscope-call
URL=http://127.0.0.1:8087/health
PROM=/var/lib/node-exporter/textfile/rtpscope_watchdog.prom

ok() { curl -fsS -o /dev/null --max-time 5 "$URL"; }

# stopped on purpose (or still starting) --> not our business
systemctl is-active -q "$UNIT" || exit 0
if ok; then exit 0; fi
# one miss can be a slow moment, two misses 15 s apart is stuck
sleep 15
systemctl is-active -q "$UNIT" || exit 0
if ok; then exit 0; fi

echo "$UNIT /health failed twice, restarting"
systemctl restart "$UNIT"

# restart count + time --> node-exporter, so grafana can alert on it
count="$(awk '/^rtpscope_watchdog_restarts_total /{print $2}' "$PROM" 2>/dev/null)"
count=$((${count:-0} + 1))
if [[ -d ${PROM%/*} ]]; then
  cat >"$PROM.tmp" <<EOF
# HELP rtpscope_watchdog_restarts_total restarts of rtpscope-call by the /health watchdog
# TYPE rtpscope_watchdog_restarts_total counter
rtpscope_watchdog_restarts_total $count
# HELP rtpscope_watchdog_last_restart_timestamp_seconds when the watchdog last restarted rtpscope-call
# TYPE rtpscope_watchdog_last_restart_timestamp_seconds gauge
rtpscope_watchdog_last_restart_timestamp_seconds $(date +%s)
EOF
  mv "$PROM.tmp" "$PROM"
fi
