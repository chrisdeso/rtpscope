#!/usr/bin/env bash
# install.sh --> the vps side of monitoring: docker + the exporters (docker-compose.yml), the
# textfile dir, the /health watchdog timer, an ADMIN_TOKEN for the app, and agent C's security/
# + scan/ pieces when they're in the repo. run as root on the vps from the repo, safe to re-run:
#   bash /opt/rtpscope/deploy/monitoring/install.sh
# run deploy/hetzner/setup.sh (or deploy.sh) first so caddy has the :9180 listener, and
# tailscale.sh first if homelab prometheus should reach it. ends with a self-check that fails loudly
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE=/etc/rtpscope/call.env
TEXTFILE_DIR=/var/lib/node-exporter/textfile

if [[ $EUID -ne 0 ]]; then
  echo "run as root (sudo -i first)" >&2
  exit 1
fi
if [[ ! -f $ENV_FILE ]]; then
  echo "$ENV_FILE is missing --> run deploy/hetzner/setup.sh first" >&2
  exit 1
fi

echo "--> docker (ubuntu's docker.io + compose v2)"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq docker.io docker-compose-v2 curl openssl
systemctl enable -q --now docker

echo "--> node-exporter textfile dir $TEXTFILE_DIR"
install -d -m 755 "$TEXTFILE_DIR"

echo "--> caddy log dir"
if id -u caddy >/dev/null 2>&1; then
  install -d -m 755 -o caddy -g caddy /var/log/caddy
  if [[ -f /var/log/caddy/access.log ]]; then chown caddy:caddy /var/log/caddy/access.log; fi
fi

echo "--> ADMIN_TOKEN in $ENV_FILE"
if grep -q '^ADMIN_TOKEN=.' "$ENV_FILE"; then
  echo "already set, kept"
else
  # setup.sh carries it over on re-runs; ban.sh reads it from here too
  sed -i '/^ADMIN_TOKEN=/d' "$ENV_FILE"
  echo "ADMIN_TOKEN=$(openssl rand -hex 32)" >>"$ENV_FILE"
  systemctl restart rtpscope-call
  echo "generated, rtpscope-call restarted"
fi

echo "--> watchdog (/health every minute, restarts a stuck call server)"
install -m 755 "$HERE/systemd/rtpscope-call-watchdog.sh" /usr/local/sbin/rtpscope-call-watchdog
install -m 644 "$HERE/systemd/rtpscope-call-watchdog.service" "$HERE/systemd/rtpscope-call-watchdog.timer" \
  /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q --now rtpscope-call-watchdog.timer

# agent C's parts: fail2ban jails + ban.sh, vuln/apt/reboot scans. before the exporters, so the
# fail2ban socket exists when the exporter starts
for part in security scan; do
  if [[ -f $HERE/$part/install.sh ]]; then
    echo "--> $part/install.sh"
    bash "$HERE/$part/install.sh"
  fi
done

echo "--> exporters (docker compose)"
docker compose -f "$HERE/docker-compose.yml" pull -q
docker compose -f "$HERE/docker-compose.yml" up -d --remove-orphans

echo "--> check"
FAILED=0
# check <name> <url> <pattern> <hint> --> retries for ~20 s, then complains
check() {
  local body=""
  for _ in $(seq 10); do
    body="$(curl -fsS --max-time 5 "$2" 2>/dev/null || true)"
    if grep -qE "$3" <<<"$body"; then
      echo "ok    $1"
      return
    fi
    sleep 2
  done
  echo "FAIL  $1 ($2 has no /$3/) --> $4" >&2
  FAILED=1
}
check node-exporter http://127.0.0.1:9100/metrics '^node_exporter_build_info' \
  "docker logs node-exporter"
check "node systemd collector" http://127.0.0.1:9100/metrics 'node_scrape_collector_success\{collector="systemd"\} 1' \
  "docker logs node-exporter (d-bus socket mounted? apparmor=unconfined set?)"
check "node textfile collector" http://127.0.0.1:9100/metrics 'node_scrape_collector_success\{collector="textfile"\} 1' \
  "ls -l $TEXTFILE_DIR"
check fail2ban-exporter http://127.0.0.1:9191/metrics '^f2b_up 1' \
  "systemctl status fail2ban; docker logs fail2ban-exporter"
check "caddy metrics (:9180)" http://127.0.0.1:9180/caddy/metrics '^caddy_' \
  "re-run deploy/hetzner/setup.sh so /etc/caddy/Caddyfile has the :9180 site"
check "app health via :9180" http://127.0.0.1:9180/health 'server is up' \
  "journalctl -u rtpscope-call -n 50"
check "app metrics via :9180" http://127.0.0.1:9180/metrics '^rtpscope_' \
  "deploy the app version with /metrics (deploy/hetzner/deploy.sh)"
if ! ip link show tailscale0 >/dev/null 2>&1; then
  echo "warn  no tailscale0 --> homelab can't scrape yet, run deploy/monitoring/tailscale.sh" >&2
fi
if [[ $FAILED == 1 ]]; then
  echo "monitoring install finished with failures (above)" >&2
  exit 1
fi
echo
echo "done --> from plex-pc: curl -s http://rtpscope-vps.barking-mahi.ts.net:9100/metrics | head"
