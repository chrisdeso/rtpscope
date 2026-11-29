#!/usr/bin/env bash
# demo.sh --> one command for a lan / hotspot demo: venv, https cert for this ip, local turn, call server
# usage: deploy/demo.sh [lan-ip]      ctrl-c stops the server and coturn
# re-run it after switching networks; the cert is remade when the ip changes.
set -euo pipefail
cd "$(dirname "$0")/.."

# default --> the address this machine uses to reach the internet, i.e. its lan ip
IP="${1:-$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')}"
PORT="${PORT:-8087}"
[[ -n "$IP" ]] || { echo "no lan ip found, are you on the hotspot? pass it: deploy/demo.sh <lan-ip>" >&2; exit 1; }
# check before touching coturn, a second copy would swap the turn secret under the running server
if ss -Hltn "sport = :$PORT" | grep -q .; then
  echo "port $PORT is already in use (another demo.sh / call server running?), stop it or set PORT=..." >&2
  exit 1
fi

if [[ ! -x .venv/bin/python ]]; then
  echo "creating .venv"
  python3 -m venv .venv
  .venv/bin/pip install -q -e '.[dev]'
fi

# browsers only allow the camera on https (or localhost), so phones need a cert for this ip
if ! openssl x509 -in certs/cert.pem -noout -checkip "$IP" 2>/dev/null | grep -q "does match" \
  || ! openssl x509 -in certs/cert.pem -noout -checkend 86400 >/dev/null 2>&1; then
  echo "making a self-signed cert for $IP"
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=rtpscope \
    -addext "subjectAltName=IP:$IP,DNS:localhost" -keyout certs/key.pem -out certs/cert.pem 2>/dev/null
fi

# local turn so phones still connect when the hotspot blocks client-to-client traffic
export TURN_SECRET="${TURN_SECRET:-$(openssl rand -hex 16)}"
deploy/dev-turn.sh "$IP" >/dev/null
trap 'docker stop rtpscope-turn >/dev/null 2>&1 || true' EXIT

if systemctl is-active -q ufw 2>/dev/null; then
  NET="$(ip -4 route | awk -v ip="$IP" '/scope link/ && $0 ~ "src "ip"( |$)" {print $1; exit}')"
  echo "ufw is active, if devices can't load the page or connect, run once:"
  echo "  sudo ufw allow from $NET to any port $PORT proto tcp"
  echo "  sudo ufw allow from $NET to any port 3478"
  echo "  sudo ufw allow from $NET to any port 49160:49260 proto udp"
fi

URL="https://$IP:$PORT/?room=demo"
echo
echo "open on every device (same wifi/hotspot): $URL"
echo "accept the certificate warning once per device. add &relay=1 to force media through turn."
echo

STUN_URL="stun:$IP:3478" TURN_URL="turn:$IP:3478?transport=udp,turn:$IP:3478?transport=tcp" \
  .venv/bin/python -m rtpscope.call.server --port "$PORT" --cert certs/cert.pem --key certs/key.pem
