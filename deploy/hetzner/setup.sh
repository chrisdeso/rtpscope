#!/usr/bin/env bash
# setup.sh --> fresh hetzner cloud vps (ubuntu 24.04) --> rtpscope call server + caddy + coturn + ufw
#
# run as root on the server (see README.md in this folder):
#   curl -fsSLO https://raw.githubusercontent.com/chrisdeso/rtpscope/main/deploy/hetzner/setup.sh
#   DOMAIN=call.example.com bash setup.sh
# or from a clone: DOMAIN=call.example.com deploy/hetzner/setup.sh
#
# settings (env vars):
#   DOMAIN      required. the name whose DNS A record points at this server
#   REPO_URL    default https://github.com/chrisdeso/rtpscope.git (public repo, no login needed)
#   BRANCH      default main
#   APP_DIR     default /opt/rtpscope
#   APP_USER    default rtpscope (system user the service runs as, no shell, no login)
#   SSH_PORT    default 22 (kept open in ufw so you don't lock yourself out)
#   PUBLIC_IP   default: detected from the default route
#   CALL_ARGS   extra server flags, e.g. "--stats-dir /var/lib/rtpscope/stats" to log call stats
#   WITH_TURN   default 1: install coturn (STUN + TURN). 0 = public STUN only, no relay
#   SRC_DIR     install from this folder (deploy.sh uploads `git archive HEAD` there) instead of
#               cloning REPO_URL; the previous install is kept in $APP_DIR.prev for rollback
#   SKIP_UFW=1  leave the firewall alone (e.g. you only use the hetzner cloud firewall)
#
# safe to re-run (after changing DOMAIN, or to update the code): it pulls, reinstalls and restarts,
# and keeps the TURN secret it generated the first time.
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
  # keep what's running now, so a bad deploy can be undone (README "Rollback")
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
# templates come from the checked-out branch, so a re-run always uses the matching versions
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
    # no relay: browsers only learn their public address, calls behind strict NATs may fail
    cat >"$ENV_FILE" <<EOF
# written by deploy/hetzner/setup.sh (WITH_TURN=0: public STUN only, no TURN relay)
STUN_URL=stun:stun.l.google.com:19302
CALL_ARGS=$CALL_ARGS
EOF
  fi
)
chgrp "$APP_USER" "$ENV_FILE"

if [[ $WITH_TURN == 1 ]]; then
  echo "--> coturn"
  sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__TURN_SECRET__|$TURN_SECRET|g" -e "s|__PUBLIC_IP__|$PUBLIC_IP|g" \
    "$HERE/turnserver.conf" >/etc/turnserver.conf
  chmod 640 /etc/turnserver.conf
  if getent group turnserver >/dev/null; then chgrp turnserver /etc/turnserver.conf; fi
  # older coturn packages ship disabled
  if [[ -f /etc/default/coturn ]]; then
    sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
  fi
fi

echo "--> caddy"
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
  ufw allow "$SSH_PORT/tcp"  # ssh first, so enabling can't lock us out
  ufw allow 80/tcp           # let's encrypt http challenge + redirect to https
  ufw allow 443/tcp          # https + websocket signaling
  ufw allow 443/udp          # http/3
  if [[ $WITH_TURN == 1 ]]; then
    ufw allow 3478             # stun/turn, udp + tcp
    ufw allow 49160:49260/udp  # turn relay ports, must match turnserver.conf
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
