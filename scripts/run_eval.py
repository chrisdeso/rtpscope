"""run_eval.py --> one H1 experiment, start to finish, no sudo.

    python scripts/run_eval.py S2 --profile bw          # 125 s, two headless browsers, one fault
    python scripts/run_eval.py all --profile bw         # S0, S1, S2, S3 back to back
    python scripts/run_eval.py S2 --profile jitter --rx # browser --> python receiver (a/v sync)

What it does, in order:
  1. re-runs itself inside a private network namespace (`unshare -rn`): we are "root" in there,
     so `tc` works on its loopback without sudo, and nothing else on the machine is slowed down
  2. starts the call server with --stats-dir runs/<tag>/
  3. opens two headless Chromium tabs that auto-join one room with the test pattern + strategy
  4. breaks the network on a timer with tc (profile below), writing each phase to faults.csv
  5. stops everything; the browsers' 1-s stats rows are in runs/<tag>/<room>.csv
     (with --rx the second peer is the python receiver, which also writes rx.csv)

Then: python scripts/analyze.py runs/<tag>
Note: loopback carries both directions, so a 500 kbit limit is shared by a->b and b->a.
"""

import argparse
import glob
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = 8099

# (start second, tc arguments or None for a clean network, label).
# faults start at 45 s: chrome ramps its sent height 180 -> 720 over the first ~27 s, so a 30 s
# start caught the tail of that ramp and mixed it up with the reaction to the fault
PROFILES = {
    # bandwidth collapse then recovery --> the main S0/S1/S2 comparison
    "bw": [
        (0, None, "clean"),
        (45, "tbf rate 500kbit burst 32kbit latency 400ms", "500kbit"),
        (75, None, "clean"),
    ],
    # delay ramps up with plenty of bandwidth --> where S3 should differ from S2
    "delay": [(0, None, "clean")]
    + [(45 + 5 * i, f"netem delay {40 * (i + 1)}ms", f"delay{40 * (i + 1)}") for i in range(6)]
    + [(75, None, "clean")],
    # random packet loss
    "loss": [(0, None, "clean"), (45, "netem loss 8%", "loss8"), (75, None, "clean")],
    # jitter: 40 ms +- 30 ms per packet (so packets also arrive out of order), plenty of bandwidth
    "jitter": [(0, None, "clean"), (45, "netem delay 40ms 30ms", "jitter30"), (75, None, "clean")],
}


def find_chrome():
    candidates = [os.environ.get("CHROME")]
    playwright = os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome")
    candidates += sorted(glob.glob(playwright))
    names = ("chromium", "google-chrome", "chromium-browser", "brave")
    candidates += [shutil.which(n) for n in names]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    sys.exit("no chromium found, set CHROME=/path/to/chrome")


def tc(args):
    subprocess.run(["tc", "qdisc", "del", "dev", "lo", "root"], stderr=subprocess.DEVNULL)
    if args:
        subprocess.run(["tc", "qdisc", "add", "dev", "lo", "root", *args.split()], check=True)


def wait_for_server(proc):
    import urllib.request

    for _ in range(50):
        if proc.poll() is not None:
            sys.exit("call server exited early")
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=0.5)
            return
        except OSError:
            time.sleep(0.2)
    sys.exit("call server did not come up")


def start_receiver(out, room, seconds):
    """caleb's python receiver as the second peer: own jitter buffer + a/v sync, and it reads the
    pattern's barcode (end-to-end delay) and flash vs beep (measured a/v offset) into rx.csv"""
    cmd = [sys.executable, "-m", "rtpscope.receiver", "--server", f"http://127.0.0.1:{PORT}",
           "--room", room, "--name", "rx", "--no-video", "--no-audio",
           "--csv", str(out / "rx.csv"), "--duration", str(seconds + 10)]  # fmt: skip
    return subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def run_one(strategy, profile, seconds, out, rx=False):
    out.mkdir(parents=True, exist_ok=True)
    chrome = find_chrome()
    server = subprocess.Popen(
        [sys.executable, "-m", "rtpscope.call.server", "--host", "127.0.0.1", "--port", str(PORT),
         "--stats-dir", str(out)],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )  # fmt: skip
    browsers, profiles = [], []
    try:
        wait_for_server(server)
        # --rx: browser "a" sends to the python receiver instead of to a second browser
        for name in ("a",) if rx else ("a", "b"):
            profile_dir = tempfile.mkdtemp(prefix="rtpscope-chrome-")
            profiles.append(profile_dir)
            url = (f"http://127.0.0.1:{PORT}/?room={strategy}&name={name}"
                   f"&pattern=1&strategy={strategy}&autojoin=1")  # fmt: skip
            browsers.append(subprocess.Popen(
                [chrome, "--headless=new", "--no-sandbox", "--mute-audio",
                 "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                 "--autoplay-policy=no-user-gesture-required",
                 "--allow-loopback-in-peer-connection",
                 "--disable-features=WebRtcHideLocalIpsWithMdns",
                 f"--user-data-dir={profile_dir}", "--window-size=1280,800", url],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            ))  # fmt: skip
            time.sleep(2)
        if rx:
            browsers.append(start_receiver(out, strategy, seconds))
            time.sleep(2)

        # fault schedule, clock starts once both browsers are in
        t0 = time.time()
        with (out / "faults.csv").open("w") as log:
            log.write("wall,second,label,tc\n")
            for start, args, label in PROFILES[profile]:
                while time.time() - t0 < start:
                    time.sleep(0.05)
                tc(args)
                log.write(f"{time.time():.3f},{start},{label},{args or ''}\n")
                log.flush()
                print(f"  t={start:>3}s  {label}", flush=True)
            while time.time() - t0 < seconds:
                time.sleep(0.2)
    finally:
        tc(None)
        for p in [*browsers, server]:
            p.terminate()
        for p in [*browsers, server]:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
        for d in profiles:
            shutil.rmtree(d, ignore_errors=True)
    stats = [f for f in out.glob("*.csv") if f.name not in ("faults.csv", "rx.csv")]
    rows = sum(1 for f in stats for _ in f.open()) - 1
    print(f"  {strategy}: {max(rows, 0)} stats rows --> {out}")


def main():
    fmt = argparse.RawTextHelpFormatter
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=fmt)
    parser.add_argument("strategy", choices=["S0", "S1", "S2", "S3", "all"])
    parser.add_argument("--profile", choices=sorted(PROFILES), default="bw")
    # 45 s warm-up (chrome ramps up from a low start bitrate), 30 s fault, 50 s to recover
    parser.add_argument("--seconds", type=int, default=125)
    parser.add_argument("--out", default=None, help="default runs/<profile>-<time>")
    # second peer = the python receiver, which measures e2e delay + a/v sync into rx.csv
    parser.add_argument("--rx", action="store_true", help="browser a --> python receiver")
    args = parser.parse_args()

    # step 1: get into our own network namespace so tc needs no sudo
    if os.environ.get("RTPSCOPE_NETNS") != "1":
        env = {**os.environ, "RTPSCOPE_NETNS": "1"}
        cmd = ["unshare", "-rn", sys.executable, *sys.argv]
        sys.exit(subprocess.call(cmd, env=env))
    subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
    # aiortc (the python receiver) ignores loopback addresses, so give it one more local address.
    # traffic to it still goes over lo, so the tc rules apply
    dummy = "ip link add rx0 type dummy && ip addr add 10.99.0.1/24 dev rx0 && ip link set rx0 up"
    subprocess.run(dummy, shell=True, check=False, stderr=subprocess.DEVNULL)
    # kill / ctrl-c --> still run the cleanup (close browsers, server)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))

    base = Path(args.out or ROOT / "runs" / f"{args.profile}-{time.strftime('%m%d-%H%M')}")
    strategies = ["S0", "S1", "S2", "S3"] if args.strategy == "all" else [args.strategy]
    for s in strategies:
        print(f"{s} on profile '{args.profile}' for {args.seconds}s", flush=True)
        run_one(s, args.profile, args.seconds, base / s, rx=args.rx)
    print(f"done. next: python scripts/analyze.py {base}")


if __name__ == "__main__":
    main()
