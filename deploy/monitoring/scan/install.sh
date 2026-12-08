#!/usr/bin/env bash
# install.sh --> textfile collectors for node-exporter + their systemd timers:
#   rtpscope-scan-pip  daily   pip-audit on the call server's venv --> rtpscope_vuln_findings
#   rtpscope-scan-osv  daily   osv-scanner on the same packages (WITH_OSV=0 to skip)
#   rtpscope-scan-apt  hourly  rtpscope_apt_upgradable, rtpscope_reboot_required
#   rtpscope-scan-git  daily   rtpscope_git_behind_origin (fetch into a private mirror, read-only)
# run as root on the vps, safe to re-run. deploy/monitoring/install.sh calls it:
#   bash /opt/rtpscope/deploy/monitoring/scan/install.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="${APP_DIR:-/opt/rtpscope}"
WITH_OSV="${WITH_OSV:-1}"
TEXTFILE_DIR=/var/lib/node-exporter/textfile
LIB=/usr/local/lib/rtpscope-scan
VENV=/opt/rtpscope-scan/venv
# shellcheck source=deploy/monitoring/scan/versions.env
. "$HERE/versions.env"

if [[ $EUID -ne 0 ]]; then
  echo "run as root (sudo -i first)" >&2
  exit 1
fi
if [[ ! -x $APP_DIR/.venv/bin/python ]]; then
  echo "no venv at $APP_DIR/.venv --> run deploy/hetzner/setup.sh first (or set APP_DIR)" >&2
  exit 1
fi

echo "--> packages + user rtpscope-scan"
DEBIAN_FRONTEND=noninteractive apt-get install -yq python3-venv git curl >/dev/null
if ! id -u rtpscope-scan >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /var/cache/rtpscope-scan --shell /usr/sbin/nologin rtpscope-scan
fi
install -d -m 755 "$TEXTFILE_DIR" "$LIB"
install -m 644 "$HERE/collect.py" "$LIB/collect.py"

echo "--> pip-audit $PIP_AUDIT_VERSION in $VENV"
if [[ ! -x $VENV/bin/pip-audit ]] || ! "$VENV/bin/pip-audit" --version 2>/dev/null | grep -q " $PIP_AUDIT_VERSION$"; then
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install -q --upgrade pip
  "$VENV/bin/pip" install -q "pip-audit==$PIP_AUDIT_VERSION"
fi

TIMERS=(rtpscope-scan-pip rtpscope-scan-apt rtpscope-scan-git)
if [[ $WITH_OSV == 1 ]]; then
  arch="$(dpkg --print-architecture)"
  want="OSV_SHA256_${arch^^}"
  echo "--> osv-scanner $OSV_VERSION ($arch)"
  if [[ -z ${!want:-} ]]; then
    echo "warn: no pinned osv-scanner checksum for $arch, skipped" >&2
  elif [[ -x $LIB/osv-scanner ]] && echo "${!want}  $LIB/osv-scanner" | sha256sum -c --status -; then
    echo "already there"
    TIMERS+=(rtpscope-scan-osv)
  else
    tmp="$(mktemp)"
    url="https://github.com/google/osv-scanner/releases/download/v$OSV_VERSION/osv-scanner_linux_$arch"
    if curl -fsSL --max-time 120 -o "$tmp" "$url" && echo "${!want}  $tmp" | sha256sum -c --status -; then
      install -m 755 "$tmp" "$LIB/osv-scanner"
      TIMERS+=(rtpscope-scan-osv)
    else
      echo "warn: osv-scanner download failed or its sha256 didn't match, skipped (pip-audit still runs)" >&2
    fi
    rm -f "$tmp"
  fi
fi

echo "--> systemd units"
for unit in pip osv apt git; do
  sed "s|__APP_DIR__|$APP_DIR|g" "$HERE/systemd/rtpscope-scan-$unit.service" \
    >"/etc/systemd/system/rtpscope-scan-$unit.service"
  install -m 644 "$HERE/systemd/rtpscope-scan-$unit.timer" /etc/systemd/system/
done
systemctl daemon-reload
if [[ $WITH_OSV != 1 || ! -x $LIB/osv-scanner ]]; then
  systemctl disable -q --now rtpscope-scan-osv.timer 2>/dev/null || true
  rm -f "$TEXTFILE_DIR/rtpscope_osv.prom"
fi
for timer in "${TIMERS[@]}"; do
  systemctl enable -q --now "$timer.timer"
done

echo "--> first run (apt + git now, the slow vuln scans in the background)"
FAILED=0
for unit in rtpscope-scan-apt rtpscope-scan-git; do
  if ! systemctl start "$unit.service"; then
    echo "$unit failed --> journalctl -u $unit -n 30" >&2
    FAILED=1
  fi
done
for timer in "${TIMERS[@]}"; do
  case "$timer" in rtpscope-scan-pip | rtpscope-scan-osv) systemctl start --no-block "$timer.service" ;; esac
done
ls -l "$TEXTFILE_DIR"/rtpscope_*.prom 2>/dev/null || true
if [[ $FAILED == 1 ]]; then exit 1; fi
echo "scan done --> systemctl list-timers 'rtpscope-scan-*'"
