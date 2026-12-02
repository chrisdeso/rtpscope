#!/usr/bin/env bash
set -euo pipefail
MODE="${1:-}"
IFACE="${2:-$(ip -4 route get 1.1.1.1 | awk '{for (i = 1; i < NF; i++) if ($i == "dev") print $(i + 1)}')}"
sudo tc qdisc del dev "$IFACE" root 2>/dev/null || true
case "$MODE" in
  bw) sudo tc qdisc add dev "$IFACE" root tbf rate 500kbit burst 32kbit latency 400ms ;;
  delay) sudo tc qdisc add dev "$IFACE" root netem delay 150ms 30ms ;;
  off) ;;
  *) echo "usage: $0 bw|delay|off [iface]" >&2; exit 1 ;;
esac
echo "$IFACE: $(tc qdisc show dev "$IFACE" | head -1)"
