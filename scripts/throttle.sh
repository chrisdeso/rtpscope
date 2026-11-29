#!/usr/bin/env bash
# throttle.sh --> break this laptop's real network for the live class demo (needs sudo).
#   scripts/throttle.sh bw [iface]      cap outgoing traffic at 500 kbit/s  --> S2/S3 step down
#   scripts/throttle.sh delay [iface]   add 150 ms (+-30) delay             --> S3 steps down, S2 doesn't
#   scripts/throttle.sh off [iface]     back to normal (always run this after the demo)
# only shapes what this laptop SENDS, so watch the HUD on the other device's tile of this laptop.
# for the recorded experiments use scripts/run_eval.py instead (no sudo, loopback only).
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
