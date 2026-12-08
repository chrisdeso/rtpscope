#!/usr/bin/env bash
# tailscale.sh --> put the vps on the tailnet as rtpscope-vps and open the exporter ports on
# tailscale0 only. run as root on the vps, safe to re-run:
#   TS_AUTHKEY=tskey-auth-... bash deploy/monitoring/tailscale.sh
#   TS_SSH=1 ...   also turn on tailscale ssh (optional; plain ssh on 2222 keeps working either way)
# the auth key is only read from the env and handed to tailscale through a temp file that's
# deleted on exit, so it never lands in ps, the shell history of the box, or this repo
set -euo pipefail

TS_HOSTNAME="${TS_HOSTNAME:-rtpscope-vps}"
TS_SSH="${TS_SSH:-0}"
# 9100 node-exporter, 9180 caddy internal (app /metrics, /admin, caddy metrics), 9191 fail2ban.
# no 9641: ubuntu's coturn has no prometheus support (see deploy/hetzner/turnserver.conf)
PORTS=(9100 9180 9191)

if [[ $EUID -ne 0 ]]; then
  echo "run as root (sudo -i first)" >&2
  exit 1
fi

echo "--> tailscale package"
if ! command -v tailscale >/dev/null; then
  # shellcheck disable=SC1091
  CODENAME="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq curl ca-certificates
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.noarmor.gpg" \
    -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/ubuntu/$CODENAME.tailscale-keyring.list" \
    -o /etc/apt/sources.list.d/tailscale.list
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -yq tailscale
fi
systemctl enable -q --now tailscaled

echo "--> tailscale up ($TS_HOSTNAME)"
if tailscale status --json 2>/dev/null | grep -q '"BackendState": *"Running"'; then
  echo "already on the tailnet, skipping login"
else
  : "${TS_AUTHKEY:?set TS_AUTHKEY (admin console > settings > keys > generate auth key)}"
  KEYFILE="$(mktemp)"
  trap 'rm -f "$KEYFILE"' EXIT
  printf '%s' "$TS_AUTHKEY" >"$KEYFILE"
  UP_ARGS=(--hostname "$TS_HOSTNAME" --auth-key "file:$KEYFILE"
    # keep the vps on its own resolver, so a tailscale outage can't break public dns lookups
    --accept-dns=false)
  if [[ $TS_SSH == 1 ]]; then UP_ARGS+=(--ssh); fi
  tailscale up "${UP_ARGS[@]}"
fi

echo "--> firewall (ufw): exporters on tailscale0 only"
# direct wireguard path; without it tailscale still works through derp relays, just slower
ufw allow 41641/udp comment 'tailscale direct'
for port in "${PORTS[@]}"; do
  ufw allow in on tailscale0 to any port "$port" proto tcp comment 'rtpscope monitoring'
done

echo
echo "tailnet ip: $(tailscale ip -4)"
echo "from plex-pc: curl -s http://$TS_HOSTNAME.barking-mahi.ts.net:9100/metrics | head"
echo "next: bash deploy/monitoring/install.sh"
