#!/usr/bin/env bash
set -euo pipefail

: "${DOMAIN:?set DOMAIN, e.g. DOMAIN=call.example.com bash setup.sh}"
REPO_URL="${REPO_URL:-https://github.com/chrisdeso/rtpscope.git}"
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/opt/rtpscope}"
APP_USER="${APP_USER:-rtpscope}"
SSH_PORT="${SSH_PORT:-22}"
CALL_ARGS="${CALL_ARGS:-}"
WITH_TURN="${WITH_TURN:-1}"
SRC_DIR="${SRC_DIR:-}"
ENV_FILE=/etc/rtpscope/call.env
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ $EUID -ne 0 ]]; then
  echo "run as root (sudo -i first)" >&2
  exit 1
fi

echo "--> packages"
apt-get update -q
PACKAGES=(python3 python3-venv git rsync caddy ufw openssl curl iproute2)
if [[ $WITH_TURN == 1 ]]; then PACKAGES+=(coturn); fi
DEBIAN_FRONTEND=noninteractive apt-get install -yq "${PACKAGES[@]}"

PUBLIC_IP="${PUBLIC_IP:-$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "src") print $(i + 1)}')}"
[[ -n $PUBLIC_IP ]] || { echo "couldn't detect the public ip, pass PUBLIC_IP=..." >&2; exit 1; }

echo "--> user $APP_USER"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi

if [[ -n $SRC_DIR ]]; then
  echo "--> code in $APP_DIR (from $SRC_DIR)"
  if [[ -d $APP_DIR && $SRC_DIR != "$APP_DIR.prev" ]]; then
    rsync -a --delete --exclude .venv "$APP_DIR/" "$APP_DIR.prev/"
  fi
  mkdir -p "$APP_DIR"
  rsync -a --delete --exclude .venv "$SRC_DIR/" "$APP_DIR/"
elif [[ -d $APP_DIR/.git ]]; then
  echo "--> code in $APP_DIR ($BRANCH)"
  git -C "$APP_DIR" fetch -q origin "$BRANCH"
  git -C "$APP_DIR" checkout -q "$BRANCH"
  git -C "$APP_DIR" reset -q --hard "origin/$BRANCH"
else
  echo "--> code in $APP_DIR ($BRANCH)"
  git clone -q --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
if [[ -f $APP_DIR/deploy/hetzner/rtpscope-call.service ]]; then HERE="$APP_DIR/deploy/hetzner"; fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

echo "--> python venv (call server only, no dev/receiver extras)"
runuser -u "$APP_USER" -- python3 -m venv "$APP_DIR/.venv"
runuser -u "$APP_USER" -- "$APP_DIR/.venv/bin/pip" install -q --upgrade pip
runuser -u "$APP_USER" -- "$APP_DIR/.venv/bin/pip" install -q -e "$APP_DIR"

echo "--> $ENV_FILE"
install -d -m 750 -o root -g "$APP_USER" /etc/rtpscope
TURN_SECRET=""
if [[ -f $ENV_FILE ]]; then TURN_SECRET="$(grep '^TURN_SECRET=' "$ENV_FILE" | cut -d= -f2-)"; fi
TURN_SECRET="${TURN_SECRET:-$(openssl rand -hex 32)}"
# monitoring vars added by hand or by deploy/monitoring/install.sh --> carried over on every re-run
EXTRA_ENV=""
if [[ -f $ENV_FILE ]]; then
  EXTRA_ENV="$(grep -E '^(ADMIN_TOKEN|BAN_FILE|GEOIP_DB|NTFY_URL|NTFY_TOKEN|JOINS_PER_MIN|WS_PER_IP)=' "$ENV_FILE" || true)"
fi
(
  umask 027
  if [[ $WITH_TURN == 1 ]]; then
    cat >"$ENV_FILE" <<EOF
# written by deploy/hetzner/setup.sh, re-run it instead of editing (the secret is kept)
STUN_URL=stun:$DOMAIN:3478
TURN_URL=turn:$DOMAIN:3478?transport=udp,turn:$DOMAIN:3478?transport=tcp
TURN_SECRET=$TURN_SECRET
CALL_ARGS=$CALL_ARGS
EOF
  else
    cat >"$ENV_FILE" <<EOF
# written by deploy/hetzner/setup.sh (WITH_TURN=0: public STUN only, no TURN relay)
STUN_URL=stun:stun.l.google.com:19302
CALL_ARGS=$CALL_ARGS
EOF
  fi
  if [[ -n $EXTRA_ENV ]]; then printf '%s\n' "$EXTRA_ENV" >>"$ENV_FILE"; fi
)
chgrp "$APP_USER" "$ENV_FILE"

if [[ $WITH_TURN == 1 ]]; then
  echo "--> coturn"
  sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__TURN_SECRET__|$TURN_SECRET|g" -e "s|__PUBLIC_IP__|$PUBLIC_IP|g" \
    "$HERE/turnserver.conf" >/etc/turnserver.conf
  chmod 640 /etc/turnserver.conf
  if getent group turnserver >/dev/null; then chgrp turnserver /etc/turnserver.conf; fi
  if [[ -f /etc/default/coturn ]]; then
    sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
  fi
fi

echo "--> caddy"
# json access log goes here (fail2ban reads it); the apt package usually makes it, this is a guarantee
install -d -m 755 -o caddy -g caddy /var/log/caddy
if [[ -f /var/log/caddy/access.log ]]; then chown caddy:caddy /var/log/caddy/access.log; fi
sed "s|__DOMAIN__|$DOMAIN|g" "$HERE/Caddyfile" >/etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

echo "--> systemd"
sed -e "s|__APP_DIR__|$APP_DIR|g" -e "s|__APP_USER__|$APP_USER|g" \
  "$HERE/rtpscope-call.service" >/etc/systemd/system/rtpscope-call.service
systemctl daemon-reload
SERVICES=(rtpscope-call caddy)
if [[ $WITH_TURN == 1 ]]; then SERVICES+=(coturn); fi
systemctl enable -q "${SERVICES[@]}"
systemctl restart "${SERVICES[@]}"

if [[ ${SKIP_UFW:-} != 1 ]]; then
  echo "--> firewall (ufw)"
  ufw allow "$SSH_PORT/tcp"
  ufw allow 80/tcp
  ufw allow 443/tcp
  ufw allow 443/udp
  if [[ $WITH_TURN == 1 ]]; then
    ufw allow 3478
    ufw allow 49160:49260/udp
  fi
  ufw --force enable
fi

echo "--> check"
sleep 2
if ! curl -fsS http://127.0.0.1:8087/health; then
  echo "call server isn't answering --> journalctl -u rtpscope-call -n 50" >&2
  exit 1
fi
echo
echo "done --> https://$DOMAIN  (the first load can take ~30 s while caddy gets the cert)"
echo "relay check: https://$DOMAIN/?room=test&relay=1 on two devices"
