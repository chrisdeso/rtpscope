#!/usr/bin/env bash
# test.sh --> run the real fail2ban (ubuntu 26.04's, like the vps) on samples/ in a throwaway
# container and check who gets banned. needs docker, changes nothing on this machine:
#   deploy/monitoring/security/test.sh
# every jail gets maxretry = 1 here, so "banned" means "the filter matched this ip". journal jails
# read the sample files instead (no journald in a container). the nftables ban action runs for
# real, inside the container's own network namespace
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE=rtpscope-f2b-test:26.04

docker build -q -t "$IMAGE" - >/dev/null <<'EOF'
FROM ubuntu:26.04
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq fail2ban nftables \
    iproute2 >/dev/null
EOF

docker run --rm -i --cap-add NET_ADMIN --cap-add NET_RAW -v "$HERE:/s:ro" "$IMAGE" bash -s <<'EOF'
set -euo pipefail
cp /s/fail2ban/filter.d/* /etc/fail2ban/filter.d/
cp /s/fail2ban/action.d/* /etc/fail2ban/action.d/
cp /s/fail2ban/fail2ban.d/* /etc/fail2ban/fail2ban.d/
sed "s|__IGNORE_IP__|192.0.2.1|" /s/fail2ban/jail.d/rtpscope.local >/etc/fail2ban/jail.d/rtpscope.local

mkdir -p /t
touch /var/log/fail2ban.log /t/caddy-access.log
override() { printf '[%s]\nbackend = polling\nmaxretry = 1\nfindtime = 1d\n' "$1"; [[ -z ${2:-} ]] || printf 'logpath = /t/%s\n' "$2"; }
{
  override sshd sshd.log
  override rtpscope-caddy-scan caddy-access.log
  override rtpscope-caddy-4xx caddy-access.log
  printf '[rtpscope-caddy-flood]\nenabled = false\n'
  override rtpscope-reject rtpscope-reject.log
  override rtpscope-ratelimit rtpscope-reject.log
  override rtpscope-coturn coturn.log
  override rtpscope-manual rtpscope-ban.log
  printf '[recidive]\nmaxretry = 2\n'
} >/etc/fail2ban/jail.d/zz-test.local
for f in sshd.log rtpscope-reject.log coturn.log rtpscope-ban.log; do touch "/t/$f"; done
fail2ban-client -t >/dev/null
fail2ban-server -b >/dev/null
sleep 2

# polling jails only read lines added after they start --> append the samples with today's stamp
stamp="$(date '+%b %e %T')"
for f in sshd.log rtpscope-reject.log coturn.log rtpscope-ban.log; do
  cut -c16- "/s/samples/$f" | sed "s/^/$stamp/" >>"/t/$f"
done
sed -E "s/\"ts\":[0-9.]+/\"ts\":$(date +%s).5/" /s/samples/caddy-access.log >>/t/caddy-access.log
sleep 10

failed=0
expect() {
  local got
  got="$(fail2ban-client get "$1" banip | tr ' ' '\n' | sort | tr '\n' ' ')"
  want="$(tr ' ' '\n' <<<"$2" | sort | tr '\n' ' ')"
  if [[ $got == "$want" ]]; then
    echo "ok    $1: $got"
  else
    echo "FAIL  $1: got [$got] want [$want]"
    failed=1
  fi
}
expect sshd "203.0.113.50 203.0.113.51 203.0.113.52"
expect rtpscope-caddy-scan "203.0.113.66 2001:db8::bad"
expect rtpscope-caddy-4xx "198.51.100.20 203.0.113.66 203.0.113.77 2001:db8::bad"
expect rtpscope-reject "203.0.113.5 203.0.113.6 2001:db8::5"
expect rtpscope-ratelimit "198.51.100.7"
expect rtpscope-coturn "203.0.113.40 203.0.113.41 203.0.113.42 2001:db8::41"
expect rtpscope-manual "203.0.113.90 198.51.100.0/24"
expect recidive "203.0.113.66 2001:db8::bad"
# every jail above drops through fail2ban's nft table except rtpscope-manual (record only)
nft list table inet f2b-table >/tmp/nft.txt
for ip in 203.0.113.66 2001:db8::41 198.51.100.7; do
  if grep -q "$ip" /tmp/nft.txt; then echo "ok    nft: $ip in f2b-table"; else echo "FAIL  nft: $ip missing"; failed=1; fi
done
if grep -q 'saddr @addr-set-rtpscope-coturn drop' /tmp/nft.txt && ! grep -q 'dport' /tmp/nft.txt; then
  echo "ok    nft: rules drop every port"
else
  echo "FAIL  nft rules:"; cat /tmp/nft.txt; failed=1
fi
exit "$failed"
EOF
