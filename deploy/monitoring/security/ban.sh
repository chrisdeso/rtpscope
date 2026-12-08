#!/usr/bin/env bash
# ban.sh --> ban, unban and kick people on the call server. installed as /usr/local/sbin/rtpscope-ban
#
#   rtpscope-ban add <ip|cidr> [reason]   app refuses + kicks them, ufw drops every port (turn too)
#   rtpscope-ban del <ip|cidr>            undo add, and lift any fail2ban ban on it
#   rtpscope-ban list                     ban file, ufw manual bans, fail2ban bans per jail
#   rtpscope-ban kick <peer-id|ip|cidr>   drop them from their call now (no ban, they can rejoin)
#   rtpscope-ban peers                    who is connected: room, peer, name, ip, browser, country
#
# talks to the app's admin api through caddy's tailnet listener (127.0.0.1:9180) with ADMIN_TOKEN
# from /etc/rtpscope/call.env. if the app is down, add/del edit BAN_FILE directly (the app re-reads
# it within 5 s). a ban is three things: the app's ban file, a ufw `deny` rule at the top (kept
# across reboots), and a record in fail2ban's rtpscope-manual jail (via the journal) so it shows
# in fail2ban + grafana. fail2ban's automatic bans live in nftables (inet f2b-table) instead
set -euo pipefail

ENV_FILE="${ENV_FILE:-/etc/rtpscope/call.env}"
API="${API:-http://127.0.0.1:9180}"
JAIL_FILE="${JAIL_FILE:-/etc/fail2ban/jail.d/rtpscope.local}"
# tests point these at fakes; on the vps they're the real tools
UFW="${UFW:-ufw}"
F2B="${F2B:-fail2ban-client}"

usage() {
  sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-1}"
}

# env_get <name> --> value from the env file, without sourcing it (it isn't shell)
env_get() {
  if [[ -r $ENV_FILE ]]; then
    grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true
  fi
}

ADMIN_TOKEN="${ADMIN_TOKEN:-$(env_get ADMIN_TOKEN)}"
BAN_FILE="${BAN_FILE:-$(env_get BAN_FILE)}"
BAN_FILE="${BAN_FILE:-/var/lib/rtpscope/banned.txt}"
NTFY_URL="${NTFY_URL:-$(env_get NTFY_URL)}"
NTFY_TOKEN="${NTFY_TOKEN:-$(env_get NTFY_TOKEN)}"

say() { printf '%s\n' "$*"; }
warn() { printf 'warn: %s\n' "$*" >&2; }
die() {
  printf '%s\n' "$*" >&2
  exit 1
}

# api <method> <path> [json] --> response body; the token goes in on stdin (-H @-) so it never
# shows up in ps
api() {
  [[ -n $ADMIN_TOKEN ]] || return 1
  local args=(-fsS --max-time 5 -X "$1" -H @-)
  if [[ -n ${3:-} ]]; then args+=(-H 'Content-Type: application/json' --data-binary "$3"); fi
  curl "${args[@]}" "$API$2" <<<"Authorization: Bearer $ADMIN_TOKEN"
}

# net_of <text> --> normalized ip or cidr (1.2.3.4, 1.2.3.0/24, 2001:db8::/48), or fails
net_of() {
  python3 -I - "$1" <<'EOF'
import ipaddress, sys
net = ipaddress.ip_network(sys.argv[1].strip(), strict=False)
single = net.num_addresses == 1
print(net.network_address if single else net)
EOF
}

# protected <net> --> fails (exit 1) if net overlaps loopback, the tailnet, or fail2ban's ignoreip
protected() {
  local ignore=""
  if [[ -r $JAIL_FILE ]]; then ignore="$(grep -m1 '^ignoreip' "$JAIL_FILE" | cut -d= -f2- || true)"; fi
  python3 -I - "$1" "127.0.0.0/8 ::1 100.64.0.0/10 fd7a:115c:a1e0::/48 $ignore" <<'EOF'
import ipaddress, sys
net = ipaddress.ip_network(sys.argv[1], strict=False)
for item in sys.argv[2].split():
    try:
        keep = ipaddress.ip_network(item, strict=False)
    except ValueError:
        continue
    if keep.version == net.version and net.overlaps(keep):
        print(keep)
        sys.exit(1)
EOF
}

# AWK_ENTRY --> awk snippet: the line's ip/cidr, comments + host masks stripped, in `entry`
# shellcheck disable=SC2016
AWK_ENTRY='{ entry = $0; sub(/#.*/, "", entry); gsub(/[[:space:]]/, "", entry)
  if (entry ~ /:/) sub(/\/128$/, "", entry); else sub(/\/32$/, "", entry) }'

# listed <net> --> true if a line of stdin bans exactly this net (comments ignored)
# the app writes single addresses as 1.2.3.4/32 or ::1/128, ban.sh as 1.2.3.4 --> both match
listed() {
  awk -v net="$1" "$AWK_ENTRY"' entry == net { found = 1 } END { exit !found }'
}

# ban_file_add / ban_file_del --> fallback when the admin api is down. same line shape the app writes
ban_file_add() {
  local dir
  dir="$(dirname "$BAN_FILE")"
  mkdir -p "$dir"
  if [[ ! -f $BAN_FILE ]]; then
    touch "$BAN_FILE"
    # the app rewrites the file by rename, so it must stay the service user's
    chown --reference="$dir" "$BAN_FILE" 2>/dev/null || true
  fi
  if ! listed "$1" <"$BAN_FILE"; then
    printf '%s  # %s %s\n' "$1" "$(date '+%Y-%m-%d %H:%M:%S')" "$2" >>"$BAN_FILE"
  fi
}

ban_file_del() {
  [[ -f $BAN_FILE ]] || return 0
  local tmp="$BAN_FILE.tmp"
  awk -v net="$1" "$AWK_ENTRY"' entry != net' "$BAN_FILE" >"$tmp"
  chown --reference="$BAN_FILE" "$tmp" 2>/dev/null || true
  chmod --reference="$BAN_FILE" "$tmp" 2>/dev/null || true
  mv "$tmp" "$BAN_FILE"
}

# drop_flows --> ufw lets established flows through, so close the open websocket (caddy's
# socket) and forget the conntrack entries (live turn relays) for this address
drop_flows() {
  local dst="$1"
  # ss wants ipv6 in brackets: [2001:db8::1] or [2001:db8::]/48
  if [[ $dst == *:* ]]; then dst="[${dst%%/*}]${dst#"${dst%%/*}"}"; fi
  ss -K dst "$dst" >/dev/null 2>&1 || true
  if [[ $1 != */* ]] && command -v conntrack >/dev/null; then
    conntrack -D -s "$1" >/dev/null 2>&1 || true
  fi
}

notify() {
  [[ -n $NTFY_URL && -n $NTFY_TOKEN ]] || return 0
  curl -fsS --max-time 5 -o /dev/null -H @- -H "Title: banned $1" -H 'Tags: no_entry' \
    --data-binary "${2:-no reason given} (by $(id -un) on $(hostname))" \
    "${NTFY_URL%/}/rtpscope" <<<"Authorization: Bearer $NTFY_TOKEN" || warn "ntfy push failed"
}

cmd_add() {
  local net reason keep
  net="$(net_of "$1" 2>/dev/null)" || die "not an ip or cidr: $1"
  # reason ends up in a ufw comment and a log line --> plain characters only
  reason="$(tr -c 'A-Za-z0-9 ._:/@-' ' ' <<<"${2:-}" | tr -s ' ' | sed 's/^ //;s/ $//' | cut -c1-120)"
  if ! keep="$(protected "$net")"; then
    die "refusing to ban $net: overlaps $keep (loopback, tailnet or fail2ban ignoreip)"
  fi

  local body result
  body="$(jq -cn --arg ip "$net" --arg reason "$reason" '{ip: $ip, reason: $reason}')"
  if result="$(api POST /admin/ban "$body" 2>/dev/null)"; then
    say "app: $(jq -r '"banned \(.banned), saved=\(.saved), kicked \(.kicked)"' <<<"$result")"
  else
    ban_file_add "$net" "$reason"
    say "app: admin api not answering, added to $BAN_FILE (picked up within 5 s)"
  fi

  # prepend = the very top for ipv4 and ipv6 alike (insert 1 fails for v6 once a v4 rule is first)
  if "$UFW" prepend deny from "$net" comment "rtpscope-ban ${reason:-manual}" >/dev/null; then
    say "ufw: deny from $net (all ports, tcp + udp)"
  else
    warn "ufw rule failed, the app ban still holds"
  fi
  drop_flows "$net"

  # the rtpscope-manual jail reads this line from the journal and records the ban
  logger -t rtpscope-ban "add ip=$net reason=${reason:-manual} by=$(id -un)"
  say "fail2ban: recorded in rtpscope-manual"
  notify "$net" "$reason"
}

cmd_del() {
  local net
  net="$(net_of "$1" 2>/dev/null)" || die "not an ip or cidr: $1"
  local body result
  body="$(jq -cn --arg ip "$net" '{ip: $ip}')"
  if result="$(api POST /admin/unban "$body" 2>/dev/null)"; then
    say "app: $(jq -r '"unbanned \(.unbanned), saved=\(.saved)"' <<<"$result")"
  else
    ban_file_del "$net"
    say "app: admin api not answering, removed from $BAN_FILE"
  fi
  # manual rule (deny) and any fail2ban rule (reject) for this exact address
  if "$UFW" delete deny from "$net" >/dev/null 2>&1; then say "ufw: removed deny from $net"; fi
  "$F2B" set rtpscope-manual unbanip "$net" >/dev/null 2>&1 || true
  if "$F2B" unban "$net" >/dev/null 2>&1; then say "fail2ban: unbanned $net in every jail"; fi
  logger -t rtpscope-ban "del ip=$net by=$(id -un)"
}

cmd_list() {
  say "== $BAN_FILE (the app refuses these)"
  if [[ -s $BAN_FILE ]]; then grep -vE '^[[:space:]]*(#|$)' "$BAN_FILE" || true; else say "(empty)"; fi
  say
  say "== ufw (manual bans; fail2ban's own bans are nft sets, listed below)"
  "$UFW" status numbered 2>/dev/null | grep -E 'DENY|REJECT' || say "(none)"
  say
  say "== fail2ban"
  local jails jail ips
  jails="$("$F2B" status 2>/dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr -d ' ' | tr ',' ' ')" || true
  for jail in $jails; do
    ips="$("$F2B" get "$jail" banip 2>/dev/null || true)"
    printf '%-22s %s\n' "$jail" "${ips:-(none)}"
  done
}

cmd_kick() {
  local target="$1" body result net
  if net="$(net_of "$target" 2>/dev/null)"; then
    body="$(jq -cn --arg ip "$net" '{ip: $ip}')"
  else
    body="$(jq -cn --arg peer "$target" '{peer: $peer}')"
  fi
  result="$(api POST /admin/kick "$body")" || die "admin api not answering (is ADMIN_TOKEN set in $ENV_FILE?)"
  say "kicked $(jq -r '.kicked' <<<"$result")"
}

cmd_peers() {
  local result
  result="$(api GET /admin/peers)" || die "admin api not answering (is ADMIN_TOKEN set in $ENV_FILE?)"
  jq -r '(["ROOM", "PEER", "NAME", "IP", "BROWSER", "OS", "CC", "SINCE"] | @tsv),
    (.[] | [.room, .peer, .name, .ip, .browser, .os, .country,
            (.joined_at | floor | strftime("%H:%M:%S"))] | @tsv)' <<<"$result" | column -t -s $'\t'
}

[[ $# -ge 1 ]] || usage
case "$1" in
  add | del | unban | list | ls)
    [[ $EUID -eq 0 || -n ${ALLOW_NON_ROOT:-} ]] || die "run as root (ufw + fail2ban need it): sudo $0 $*"
    ;;
esac
case "$1" in
  add) [[ $# -ge 2 ]] || usage; cmd_add "$2" "${*:3}" ;;
  del | unban) [[ $# -eq 2 ]] || usage; cmd_del "$2" ;;
  list | ls) cmd_list ;;
  kick) [[ $# -eq 2 ]] || usage; cmd_kick "$2" ;;
  peers | who) cmd_peers ;;
  -h | --help | help) usage 0 ;;
  *) usage ;;
esac
