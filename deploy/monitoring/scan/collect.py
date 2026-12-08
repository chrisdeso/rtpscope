# collect.py --> node-exporter textfile collectors for the vps: known vulns in the call server's
# python packages (pip-audit, osv-scanner), pending apt updates + reboot, and how far the deployed
# code is behind origin/main. stdlib only, so it runs on the system python3 too.
#   collect.py pip-audit --venv /opt/rtpscope/.venv --out /var/lib/rtpscope-scan/pip_audit.prom
#   collect.py osv --venv /opt/rtpscope/.venv --out .../osv.prom
#   collect.py apt --out .../apt.prom
#   collect.py git --app-dir /opt/rtpscope --mirror /var/cache/rtpscope-scan/rtpscope.git --out ...
#   collect.py publish .../apt.prom   (root: copy into /var/lib/node-exporter/textfile)
# a collector that fails exits 1 and leaves the previous .prom alone, so its
# rtpscope_scan_last_success_timestamp_seconds goes stale and grafana alerts on the age
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

TEXTFILE_DIR = Path(os.environ.get("TEXTFILE_DIR", "/var/lib/node-exporter/textfile"))
OSV_API = os.environ.get("OSV_API", "https://api.osv.dev/v1/vulns/")
SEVERITIES = ["critical", "high", "medium", "low", "unknown"]

# same HELP text in every file --> node-exporter merges a metric spread over several .prom files
HELP = {
    "rtpscope_vuln_findings": "Known vulnerabilities in the deployed python packages",
    "rtpscope_vuln_package_info": "One series per vulnerable package and advisory",
    "rtpscope_scan_last_success_timestamp_seconds": "Unix time of the scanner's last good run",
    "rtpscope_apt_upgradable": "Packages apt would upgrade (security = from a -security pocket)",
    "rtpscope_reboot_required": "1 when /var/run/reboot-required exists",
    "rtpscope_git_behind_origin": "Commits on origin/main not in the deployed code (-1 = unknown)",
    "rtpscope_git_deployed_info": "The deployed commit",
}


def label_value(value):
    return str(value).replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def sample(name, labels, value):
    inner = ",".join(f'{k}="{label_value(v)}"' for k, v in labels.items())
    return f"{name}{{{inner}}} {value}" if inner else f"{name} {value}"


# render --> {metric: [(labels, value), ...]} in text exposition format
def render(metrics):
    lines = []
    for name, rows in metrics.items():
        lines.append(f"# HELP {name} {HELP[name]}")
        lines.append(f"# TYPE {name} gauge")
        lines += [sample(name, labels, value) for labels, value in rows]
    return "\n".join(lines) + "\n"


# write_atomic --> temp file in the same dir + rename, so node-exporter never reads half a file
def write_atomic(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)
    print(f"wrote {path}")


def done(scanner):
    return [({"scanner": scanner}, int(time.time()))]


# ---- python packages


def bucket(word):
    word = (word or "").lower()
    if word == "moderate":
        return "medium"
    return word if word in SEVERITIES else "unknown"


def bucket_score(score):
    try:
        score = float(score)
    except (TypeError, ValueError):
        return "unknown"
    if score >= 9:
        return "critical"
    if score >= 7:
        return "high"
    if score >= 4:
        return "medium"
    return "low" if score > 0 else "unknown"


# osv_severity --> severity of an advisory from osv.dev. github advisories (GHSA-*) carry a plain
# LOW/MODERATE/HIGH/CRITICAL, so try those ids first
def osv_severity(ids):
    for vuln_id in sorted(ids, key=lambda i: not i.startswith("GHSA-")):
        try:
            with urllib.request.urlopen(OSV_API + vuln_id, timeout=15) as resp:
                data = json.load(resp)
        except (OSError, ValueError) as err:
            print(f"osv lookup {vuln_id}: {err}")
            continue
        word = (data.get("database_specific") or {}).get("severity")
        if word:
            return bucket(word)
    return "unknown"


def vuln_metrics(scanner, findings):
    counts = dict.fromkeys(SEVERITIES, 0)
    for f in findings:
        counts[f["severity"]] += 1
    rows = [({"scanner": scanner, "severity": s}, n) for s, n in counts.items()]
    info = [
        (
            {
                "scanner": scanner,
                "package": f["package"],
                "version": f["version"],
                "id": f["id"],
                "severity": f["severity"],
                "fixed_in": f["fixed_in"],
            },
            1,
        )
        for f in findings
    ]
    metrics = {"rtpscope_vuln_findings": rows}
    if info:
        metrics["rtpscope_vuln_package_info"] = info
    metrics["rtpscope_scan_last_success_timestamp_seconds"] = done(scanner)
    return metrics


def run_json(cmd, env=None, ok_codes=(0, 1)):
    print("running " + " ".join(cmd))
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env, check=False)
    if proc.returncode not in ok_codes:
        sys.stderr.write(proc.stderr[-4000:])
        raise SystemExit(f"{cmd[0]} exited {proc.returncode}")
    try:
        return json.loads(proc.stdout)
    except ValueError:
        sys.stderr.write(proc.stderr[-4000:])
        raise SystemExit(f"{cmd[0]} printed no json") from None


# pip_audit --> audit the venv's installed packages. pip-audit runs from its own venv and looks
# into the app's one through PIPAPI_PYTHON_LOCATION; the editable rtpscope package is skipped
def pip_audit(args):
    env = dict(os.environ, PIPAPI_PYTHON_LOCATION=str(Path(args.venv) / "bin" / "python"))
    cmd = [args.pip_audit, "--format", "json", "--progress-spinner", "off", "--skip-editable"]
    if args.cache_dir:
        cmd += ["--cache-dir", args.cache_dir]
    data = run_json(cmd, env=env)
    deps = data["dependencies"] if isinstance(data, dict) else data
    findings = []
    for dep in deps:
        # pypi lists one advisory under several ids (PYSEC + GHSA + CVE) --> count it once
        seen = set()
        for vuln in dep.get("vulns", []):
            ids = [vuln["id"], *vuln.get("aliases", [])]
            if seen & set(ids):
                continue
            seen |= set(ids)
            findings.append(
                {
                    "package": dep["name"],
                    "version": dep.get("version", ""),
                    "id": vuln["id"],
                    "severity": osv_severity(ids),
                    "fixed_in": ",".join(vuln.get("fix_versions", [])),
                }
            )
    print(f"pip-audit: {len(deps)} packages, {len(findings)} findings")
    write_atomic(args.out, render(vuln_metrics("pip-audit", findings)))


# osv --> osv-scanner over a pip freeze of the venv (exact versions, no lockfile needed)
def osv(args):
    python = str(Path(args.venv) / "bin" / "python")
    freeze = subprocess.run(
        [python, "-m", "pip", "freeze", "--exclude-editable"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    with tempfile.TemporaryDirectory() as tmp:
        reqs = Path(tmp) / "requirements.txt"
        reqs.write_text(freeze)
        cmd = [args.osv_scanner, "scan", "source", "--format", "json", "-L", str(reqs)]
        # 128 --> no packages found, fine for an empty venv
        data = run_json(cmd, ok_codes=(0, 1, 128))
    findings = []
    for result in data.get("results") or []:
        for pkg in result.get("packages") or []:
            info = pkg.get("package", {})
            vulns = {v["id"]: v for v in pkg.get("vulnerabilities") or []}
            for group in pkg.get("groups") or []:
                ids = group.get("ids") or []
                fixed = set()
                for vuln_id in ids:
                    for affected in vulns.get(vuln_id, {}).get("affected", []):
                        for rng in affected.get("ranges", []):
                            fixed |= {e["fixed"] for e in rng.get("events", []) if "fixed" in e}
                findings.append(
                    {
                        "package": info.get("name", ""),
                        "version": info.get("version", ""),
                        "id": ids[0] if ids else "",
                        "severity": bucket_score(group.get("max_severity")),
                        "fixed_in": ",".join(sorted(fixed)),
                    }
                )
    print(f"osv-scanner: {len(freeze.splitlines())} packages, {len(findings)} findings")
    write_atomic(args.out, render(vuln_metrics("osv-scanner", findings)))


# ---- apt + reboot

INST = re.compile(r"^Inst (\S+) (?:\[[^\]]*\] )?\((\S+) (.*)\)")


# apt --> what a dist-upgrade would install right now, from the lists apt-daily keeps fresh.
# a simulation (-s), so it needs no root and takes no lock
def apt(args):
    cmd = [
        "apt-get",
        "-s",
        "-o",
        "Debug::NoLocking=true",
        "-o",
        "APT::Get::Show-User-Simulation-Note=false",
        "dist-upgrade",
    ]
    proc = subprocess.run(
        cmd, capture_output=True, text=True, env=dict(os.environ, LC_ALL="C"), check=False
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr[-4000:])
        raise SystemExit(f"apt-get exited {proc.returncode}")
    total = security = 0
    for line in proc.stdout.splitlines():
        match = INST.match(line)
        if not match:
            continue
        total += 1
        if "-security" in match.group(3):
            security += 1
    reboot = 1 if Path(args.reboot_file).exists() else 0
    print(f"apt: {total} upgradable, {security} security, reboot required {reboot}")
    metrics = {
        "rtpscope_apt_upgradable": [({"kind": "security"}, security), ({"kind": "all"}, total)],
        "rtpscope_reboot_required": [({}, reboot)],
        "rtpscope_scan_last_success_timestamp_seconds": done("apt"),
    }
    write_atomic(args.out, render(metrics))


# ---- git


def git(*cmd, check=True):
    proc = subprocess.run(
        ["git", "-c", "safe.directory=*", *cmd], capture_output=True, text=True, check=False
    )
    if check and proc.returncode != 0:
        sys.stderr.write(proc.stderr[-4000:])
        raise SystemExit(f"git {cmd[0]} exited {proc.returncode}")
    return proc.stdout.strip() if proc.returncode == 0 else ""


# deployed_commit --> (sha, source). a git checkout has .git; an upload deploy (deploy.sh, git
# archive) has no .git, but archive fills in scan/REVISION through export-subst (.gitattributes)
def deployed_commit(app_dir):
    app_dir = Path(app_dir)
    if (app_dir / ".git").exists():
        sha = git("-C", str(app_dir), "rev-parse", "HEAD", check=False)
        if sha:
            return sha, "git"
    rev = app_dir / "deploy" / "monitoring" / "scan" / "REVISION"
    if rev.exists():
        sha = rev.read_text().strip()
        if re.fullmatch(r"[0-9a-f]{40}", sha):
            return sha, "archive"
    return "", "unknown"


# git_behind --> fetch origin/main into a private bare mirror (never touches the app's checkout)
# and count the commits the deploy is missing
def git_behind(args):
    sha, source = deployed_commit(args.app_dir)
    mirror = Path(args.mirror)
    if not (mirror / "HEAD").exists():
        mirror.parent.mkdir(parents=True, exist_ok=True)
        git("init", "-q", "--bare", str(mirror))
    ref = f"refs/heads/{args.branch}"
    git(
        "-C",
        str(mirror),
        "fetch",
        "-q",
        "--no-tags",
        "--filter=blob:none",
        args.repo,
        f"+{ref}:{ref}",
    )
    behind = -1
    # a commit that never reached github (deployed from a local branch) --> -1
    if sha and git(
        "-C", str(mirror), "rev-parse", "-q", "--verify", f"{sha}^{{commit}}", check=False
    ):
        behind = int(git("-C", str(mirror), "rev-list", "--count", f"{sha}..{ref}"))
    if behind < 0:
        print(f"deployed commit {sha or '?'} ({source}) isn't on origin/{args.branch}")
    else:
        print(f"deployed {sha[:12]} ({source}) is {behind} behind origin/{args.branch}")
    metrics = {
        "rtpscope_git_behind_origin": [({"branch": args.branch}, behind)],
        "rtpscope_git_deployed_info": [({"commit": sha[:12] or "unknown", "source": source}, 1)],
        "rtpscope_scan_last_success_timestamp_seconds": done("git"),
    }
    write_atomic(args.out, render(metrics))


# ---- publish


# publish --> (root) copy a collector's file into node-exporter's textfile dir, atomically
def publish(args):
    src = Path(args.file)
    dst = TEXTFILE_DIR / src.name
    fd, tmp = tempfile.mkstemp(dir=TEXTFILE_DIR, prefix=f".{src.name}.")
    os.close(fd)
    shutil.copyfile(src, tmp)
    os.chmod(tmp, 0o644)
    os.replace(tmp, dst)
    print(f"published {dst}")


def main():
    parser = argparse.ArgumentParser(description="rtpscope textfile collectors")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("pip-audit")
    p.add_argument("--venv", default="/opt/rtpscope/.venv")
    p.add_argument("--pip-audit", default=str(Path(sys.executable).parent / "pip-audit"))
    p.add_argument("--cache-dir", default=os.environ.get("CACHE_DIRECTORY"))
    p.add_argument("--out", required=True)
    p.set_defaults(run=pip_audit)

    p = sub.add_parser("osv")
    p.add_argument("--venv", default="/opt/rtpscope/.venv")
    p.add_argument("--osv-scanner", default="/usr/local/lib/rtpscope-scan/osv-scanner")
    p.add_argument("--out", required=True)
    p.set_defaults(run=osv)

    p = sub.add_parser("apt")
    p.add_argument("--reboot-file", default="/var/run/reboot-required")
    p.add_argument("--out", required=True)
    p.set_defaults(run=apt)

    p = sub.add_parser("git")
    p.add_argument("--app-dir", default="/opt/rtpscope")
    p.add_argument("--repo", default="https://github.com/chrisdeso/rtpscope.git")
    p.add_argument("--branch", default="main")
    p.add_argument("--mirror", default="/var/cache/rtpscope-scan/rtpscope.git")
    p.add_argument("--out", required=True)
    p.set_defaults(run=git_behind)

    p = sub.add_parser("publish")
    p.add_argument("file")
    p.set_defaults(run=publish)

    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
