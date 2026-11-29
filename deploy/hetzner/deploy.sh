#!/usr/bin/env bash
# deploy.sh --> push the committed code to a hetzner vps and (re)run setup.sh there, from your laptop
#
#   deploy/hetzner/deploy.sh <ssh-host> <domain> [--turn] [--git] [--dry-run]
#
#   <ssh-host>  anything ssh accepts: root@203.0.113.7, or an alias from ~/.ssh/config
#   <domain>    the name whose DNS A record points at that server (or <ip-with-dashes>.sslip.io)
#   --turn      also install + configure coturn (STUN/TURN relay, opens 3478 + 49160-49260/udp).
#               recommended for the class demo: without it, calls behind strict NATs can fail
#   --git       let the server `git clone` BRANCH from github instead of uploading this checkout
#               (only works once the branch is pushed)
#   --dry-run   print every command instead of running it; touches nothing, needs no server
#
# default delivery: `git archive HEAD` of this checkout (committed files only, so no .venv,
# runs/, certs or .env) is uploaded to /tmp/rtpscope-src and setup.sh installs it from there,
# keeping the previous install in /opt/rtpscope.prev. setup.sh is idempotent: re-run deploy.sh
# after every change. optional settings come from deploy/hetzner/.env (see .env.example).
set -euo pipefail

usage() {
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-1}"
}

HOST="" DOMAIN="" TURN=0 GIT=0 DRY=0
for arg in "$@"; do
  case "$arg" in
    --turn) TURN=1 ;;
    --git) GIT=1 ;;
    --dry-run) DRY=1 ;;
    -h | --help) usage 0 ;;
    -*) echo "unknown option $arg" >&2; usage ;;
    *) if [[ -z $HOST ]]; then HOST="$arg"; elif [[ -z $DOMAIN ]]; then DOMAIN="$arg"; else usage; fi ;;
  esac
done
[[ -n $HOST && -n $DOMAIN ]] || usage

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# optional overrides (BRANCH, CALL_ARGS, SSH_OPTS, ...), never committed
if [[ -f $HERE/.env ]]; then
  # shellcheck disable=SC1091
  set -a && . "$HERE/.env" && set +a
fi
BRANCH="${BRANCH:-main}"
APP_DIR="${APP_DIR:-/opt/rtpscope}"
CALL_ARGS="${CALL_ARGS:-}"
SSH_OPTS="${SSH_OPTS:-}"
SRC=/tmp/rtpscope-src

# shellcheck disable=SC2086  # SSH_OPTS is a list of flags on purpose
ssh_() { ssh $SSH_OPTS -o ConnectTimeout=10 "$HOST" "$@"; }
say() { printf '\n--> %s\n' "$*"; }
# run a local command, or just show it with --dry-run
run() {
  if [[ $DRY == 1 ]]; then printf '[dry-run] %s\n' "$*"; else "$@"; fi
}
# same for a command on the server
remote() {
  if [[ $DRY == 1 ]]; then printf '[dry-run] ssh %s "%s"\n' "$HOST" "$*"; else ssh_ "$*"; fi
}

say "preflight"
if [[ $DRY == 1 ]]; then
  echo "[dry-run] ssh $HOST true             # reachable, key works"
  echo "[dry-run] ssh $HOST 'id -u'          # root, or passwordless sudo"
  echo "[dry-run] dig +short A $DOMAIN       # must include the server's public ipv4"
  SUDO="sudo -n"
else
  ssh_ -o BatchMode=yes true || { echo "can't ssh to $HOST (key loaded? ssh-add ~/.ssh/hetzner)" >&2; exit 1; }
  if [[ "$(ssh_ id -u)" == 0 ]]; then
    SUDO=""
  elif ssh_ sudo -n true 2>/dev/null; then
    SUDO="sudo -n"
  else
    echo "$HOST: not root and no passwordless sudo" >&2
    exit 1
  fi
  SERVER_IP="$(ssh_ "ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if (\$i == \"src\") print \$(i + 1)}'")"
  if command -v dig >/dev/null; then
    DNS_IPS="$(dig +short A "$DOMAIN" | tr '\n' ' ')"
  else
    DNS_IPS="$(getent ahostsv4 "$DOMAIN" | awk '{print $1}' | sort -u | tr '\n' ' ')"
  fi
  echo "server ipv4: $SERVER_IP   $DOMAIN resolves to: ${DNS_IPS:-nothing}"
  if [[ " $DNS_IPS " != *" $SERVER_IP "* ]]; then
    echo "DNS: $DOMAIN does not point at $SERVER_IP yet. add the A record (Cloudflare: proxy OFF," >&2
    echo "grey cloud) and wait for 'dig +short $DOMAIN' to show it; caddy can't get a cert until then" >&2
    exit 1
  fi
  if ! ssh_ "grep -q 'Ubuntu 24' /etc/os-release"; then
    echo "warning: not Ubuntu 24.04, setup.sh is only tested there" >&2
  fi
fi

ENVS="DOMAIN=$DOMAIN WITH_TURN=$TURN APP_DIR=$APP_DIR BRANCH=$BRANCH CALL_ARGS=$(printf %q "$CALL_ARGS")"
if [[ $GIT == 1 ]]; then
  say "server clones $BRANCH from github"
  remote "command -v git >/dev/null || { ${SUDO:+$SUDO }apt-get update -q && ${SUDO:+$SUDO }apt-get install -yq git; }"
  remote "rm -rf $SRC && git clone -q --depth 1 --branch $BRANCH https://github.com/chrisdeso/rtpscope.git $SRC"
  # setup.sh still installs from the clone in $SRC, so rollback works the same way
else
  say "upload $(git -C "$REPO" rev-parse --short HEAD) (committed files only)"
  if [[ -n "$(git -C "$REPO" status --porcelain --untracked-files=no)" ]]; then
    echo "note: uncommitted changes are NOT deployed, only HEAD" >&2
  fi
  if [[ $DRY == 1 ]]; then
    echo "[dry-run] git -C $REPO archive --format=tar HEAD | ssh $HOST 'rm -rf $SRC && mkdir -p $SRC && tar -x -C $SRC'"
  else
    git -C "$REPO" archive --format=tar HEAD | ssh_ "rm -rf $SRC && mkdir -p $SRC && tar -x -C $SRC"
  fi
fi

say "setup.sh on the server (packages, user, venv, caddy$([[ $TURN == 1 ]] && echo ", coturn"), systemd, ufw)"
remote "${SUDO:+$SUDO }env $ENVS SRC_DIR=$SRC bash $SRC/deploy/hetzner/setup.sh"

say "health check from here"
URL="https://$DOMAIN"
run curl -fsS --max-time 20 "$URL/health"
[[ $DRY == 1 ]] || echo
# a websocket handshake must come back as 101 Switching Protocols
WS_ARGS=(-s -o /dev/null -w '%{http_code}' --http1.1 --max-time 5
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13'
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$URL/ws")
if [[ $DRY == 1 ]]; then
  echo "[dry-run] curl ${WS_ARGS[*]@Q}   # expect 101"
else
  code="$(curl "${WS_ARGS[@]}" || true)"
  if [[ $code != 101 ]]; then
    echo "websocket check failed (HTTP $code), see: ssh $HOST journalctl -u caddy -u rtpscope-call -n 50" >&2
    exit 1
  fi
  echo "websocket /ws: 101 ok"
fi
if [[ $TURN == 1 ]]; then
  remote "systemctl is-active coturn && ss -lun | grep -q ':3478 '"
fi

say "done"
cat <<EOF
open $URL  (two devices, same room). TURN check: $URL/?room=test&relay=1
rollback: ssh $HOST "${SUDO:+$SUDO }env $ENVS SRC_DIR=$APP_DIR.prev bash $APP_DIR.prev/deploy/hetzner/setup.sh"
logs:     ssh $HOST journalctl -u rtpscope-call -u caddy$([[ $TURN == 1 ]] && echo " -u coturn") -f
EOF
