#!/usr/bin/env bash
# install.sh --> fail2ban jails (ssh, caddy, call server, coturn, manual bans, recidive) on nftables,
# the ban tool (/usr/local/sbin/rtpscope-ban) and security-only unattended upgrades.
# run as root on the vps, safe to re-run. deploy/monitoring/install.sh calls it:
#   bash /opt/rtpscope/deploy/monitoring/security/install.sh
# IGNORE_IP="203.0.113.7 198.51.100.0/24" --> addresses fail2ban never bans (your home ip). when
# unset, the ones from the last run (or a hand-made /etc/fail2ban/jail.local) are kept
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JAIL=/etc/fail2ban/jail.d/rtpscope.local
# always in the jail file, so not worth carrying over
BUILTIN_IGNORE="127.0.0.1/8 ::1 100.64.0.0/10 fd7a:115c:a1e0::/48"

if [[ $EUID -ne 0 ]]; then
  echo "run as root (sudo -i first)" >&2
  exit 1
fi

echo "--> packages (fail2ban, conntrack, jq, unattended-upgrades)"
DEBIAN_FRONTEND=noninteractive apt-get install -yq fail2ban python3-systemd nftables conntrack jq ufw \
  unattended-upgrades >/dev/null

echo "--> fail2ban ignoreip"
if [[ -z ${IGNORE_IP:-} ]]; then
  # last run's file first, then whatever was set up by hand
  for f in "$JAIL" /etc/fail2ban/jail.local; do
    if [[ -f $f ]] && grep -q '^ignoreip' "$f"; then
      IGNORE_IP="$(grep -m1 '^ignoreip' "$f" | cut -d= -f2-)"
      break
    fi
  done
fi
EXTRA=""
for ip in ${IGNORE_IP:-}; do
  if [[ " $BUILTIN_IGNORE " != *" $ip "* && $ip != 127.0.0.1 && $ip != __IGNORE_IP__ ]]; then
    EXTRA+="$ip "
  fi
done
EXTRA="${EXTRA% }"
if [[ -z $EXTRA ]]; then
  echo "warn: no IGNORE_IP --> your own ip can get banned. re-run with IGNORE_IP=<your home ip>" >&2
fi
echo "never banned: $BUILTIN_IGNORE ${EXTRA:-(no extra)}"

echo "--> fail2ban config"
install -m 644 "$HERE"/fail2ban/filter.d/*.conf /etc/fail2ban/filter.d/
install -m 644 "$HERE"/fail2ban/action.d/*.conf /etc/fail2ban/action.d/
install -m 644 "$HERE/fail2ban/fail2ban.d/rtpscope.local" /etc/fail2ban/fail2ban.d/rtpscope.local
sed "s|__IGNORE_IP__|$EXTRA|" "$HERE/fail2ban/jail.d/rtpscope.local" >"$JAIL.tmp"
chmod 644 "$JAIL.tmp"
mv "$JAIL.tmp" "$JAIL"

# the caddy jails refuse to start without the log file, and caddy only makes it on the first request
owner=root
if id -u caddy >/dev/null 2>&1; then owner=caddy; fi
install -d -m 755 -o "$owner" -g "$owner" /var/log/caddy
if [[ ! -f /var/log/caddy/access.log ]]; then
  install -m 640 -o "$owner" -g "$owner" /dev/null /var/log/caddy/access.log
fi

if ! fail2ban-client -t >/dev/null 2>&1; then
  fail2ban-client -t >&2 || true
  echo "fail2ban config test failed (above), the running fail2ban was left alone" >&2
  exit 1
fi
systemctl enable -q fail2ban
if systemctl is-active -q fail2ban; then
  fail2ban-client reload >/dev/null
  echo "reloaded"
else
  systemctl start fail2ban
  echo "started"
fi

if ! ufw status | grep -q '^Status: active'; then
  echo "warn: ufw is inactive, rtpscope-ban's manual bans do nothing until it's on" >&2
fi

if [[ -f /etc/turnserver.conf ]] && ! grep -qx 'verbose' /etc/turnserver.conf; then
  echo "warn: no 'verbose' in /etc/turnserver.conf --> coturn doesn't log client ips, so the" >&2
  echo "      rtpscope-coturn jail never fires. add it (deploy/hetzner/turnserver.conf) and restart coturn" >&2
fi

echo "--> rtpscope-ban"
install -m 755 "$HERE/ban.sh" /usr/local/sbin/rtpscope-ban

echo "--> unattended-upgrades (security only, no auto reboot)"
install -m 644 "$HERE/apt/20auto-upgrades" /etc/apt/apt.conf.d/20auto-upgrades
install -m 644 "$HERE/apt/52rtpscope-unattended-upgrades" /etc/apt/apt.conf.d/52rtpscope-unattended-upgrades
if [[ -d /etc/needrestart/conf.d ]]; then
  install -m 644 "$HERE/apt/needrestart-rtpscope.conf" /etc/needrestart/conf.d/rtpscope.conf
fi
systemctl enable -q --now apt-daily.timer apt-daily-upgrade.timer

echo "--> check"
sleep 1
fail2ban-client status | sed -n 's/.*Jail list:[[:space:]]*/jails: /p'
for jail in sshd rtpscope-caddy-scan rtpscope-reject rtpscope-coturn recidive; do
  if ! fail2ban-client status "$jail" >/dev/null 2>&1; then
    echo "jail $jail isn't running --> journalctl -u fail2ban -n 50" >&2
    exit 1
  fi
done
echo "security done --> rtpscope-ban list"
