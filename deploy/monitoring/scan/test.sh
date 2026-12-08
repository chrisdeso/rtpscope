#!/usr/bin/env bash
# test.sh --> run every collector in a throwaway ubuntu 26.04 container against a fake app venv
# (old requests/urllib3/jinja2 with known advisories) and a real clone of the repo a few commits
# back, then check the .prom files with promtool. needs docker + internet (pypi, osv.dev, github),
# changes nothing on this machine:
#   deploy/monitoring/scan/test.sh [outdir]
# uses the amd64 osv-scanner on x86 machines (same release + checksum file as install.sh)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$(realpath -m "${1:-$(mktemp -d)}")"
mkdir -p "$OUT"
IMAGE=rtpscope-scan-test:26.04
set -a
# shellcheck source=deploy/monitoring/scan/versions.env
. "$HERE/versions.env"
set +a

docker build -q -t "$IMAGE" - >/dev/null <<'EOF'
FROM ubuntu:26.04
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -yq python3-venv git curl \
    ca-certificates >/dev/null
EOF

docker run --rm -i -v "$HERE:/scan:ro" -v "$OUT:/out" -e PIP_AUDIT_VERSION -e OSV_VERSION \
  -e OSV_SHA256_AMD64 -e OSV_SHA256_ARM64 "$IMAGE" bash -s <<'EOF'
set -euo pipefail
arch="$(dpkg --print-architecture)"
echo "--> fake app venv"
python3 -m venv /opt/rtpscope/.venv
/opt/rtpscope/.venv/bin/pip install -q --no-deps requests==2.19.1 urllib3==1.24.1 jinja2==2.10
echo "--> pip-audit $PIP_AUDIT_VERSION in its own venv"
python3 -m venv /opt/rtpscope-scan/venv
/opt/rtpscope-scan/venv/bin/pip install -q "pip-audit==$PIP_AUDIT_VERSION"
echo "--> osv-scanner $OSV_VERSION ($arch)"
want="OSV_SHA256_${arch^^}"
curl -fsSL -o /tmp/osv-scanner \
  "https://github.com/google/osv-scanner/releases/download/v$OSV_VERSION/osv-scanner_linux_$arch"
echo "${!want}  /tmp/osv-scanner" | sha256sum -c -
chmod 755 /tmp/osv-scanner
echo "--> app checkout 3 commits behind main"
git clone -q https://github.com/chrisdeso/rtpscope.git /opt/app
git -C /opt/app checkout -q origin/main~3

C="/opt/rtpscope-scan/venv/bin/python /scan/collect.py"
$C pip-audit --venv /opt/rtpscope/.venv --cache-dir /tmp/pa-cache --out /out/rtpscope_pip_audit.prom
$C osv --venv /opt/rtpscope/.venv --osv-scanner /tmp/osv-scanner --out /out/rtpscope_osv.prom
touch /tmp/reboot-required
python3 /scan/collect.py apt --reboot-file /tmp/reboot-required --out /out/rtpscope_apt.prom
python3 /scan/collect.py git --app-dir /opt/app --mirror /tmp/mirror.git --out /out/rtpscope_git.prom
# upload deploys have no .git, only REVISION (filled in by git archive)
rm -rf /opt/app2 && mkdir -p /opt/app2/deploy/monitoring/scan
git -C /opt/app rev-parse HEAD >/opt/app2/deploy/monitoring/scan/REVISION
python3 /scan/collect.py git --app-dir /opt/app2 --mirror /tmp/mirror.git --out /out/rtpscope_git_archive.prom
# publish into a textfile dir, as the root ExecStartPost does
mkdir -p /out/textfile
TEXTFILE_DIR=/out/textfile python3 /scan/collect.py publish /out/rtpscope_apt.prom
chmod -R a+rX /out
EOF

echo "--> promtool check metrics"
failed=0
for f in "$OUT"/*.prom; do
  if docker run --rm -i --entrypoint promtool prom/prometheus:v3.16.0 check metrics <"$f"; then
    echo "ok    $(basename "$f")"
  else
    echo "FAIL  $(basename "$f")"
    failed=1
  fi
done
# all files together, the way node-exporter merges them
cat "$OUT"/rtpscope_pip_audit.prom "$OUT"/rtpscope_osv.prom >"$OUT/merged.txt"
echo "output in $OUT"
exit "$failed"
