"""analyze.py --> numbers + plots for the report from run_eval.py output.

    python scripts/analyze.py runs/bw-1122            # every S*/ folder inside
    python scripts/analyze.py runs/bw-1122 --no-plots

Writes <run>/summary.md (one table, rows = strategy x phase) and <run>/*.png (if matplotlib is
installed). Both browsers run the same strategy, so each number is the mean over both directions.

Phases come from faults.csv: "before" = clean warm-up, "fault" = network broken,
"after" = clean again.
"""

import argparse
import csv
import statistics
from itertools import pairwise
from pathlib import Path


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def load(strategy_dir):
    faults = list(csv.DictReader((strategy_dir / "faults.csv").open()))
    t0 = float(faults[0]["wall"])
    # phase boundaries: first broken step, first clean step after it
    broken = [float(f["wall"]) - t0 for f in faults if f["tc"]]
    fault_start = broken[0] if broken else None
    clean = [float(f["wall"]) - t0 for f in faults if not f["tc"]]
    fault_end = next((c for c in clean if c > (fault_start or 0)), None)
    rows = []
    for path in strategy_dir.glob("*.csv"):
        if path.name in ("faults.csv", "rx.csv"):
            continue
        for r in csv.DictReader(path.open()):
            r = {k: (num(v) if num(v) is not None else v) for k, v in r.items()}
            r["sec"] = r["wall"] - t0
            # rows from before the fault clock started (first browser waiting for the second)
            if r["sec"] >= 0:
                rows.append(r)
    rows.sort(key=lambda r: r["sec"])
    return rows, fault_start, fault_end, faults


def phase(sec, start, end):
    if start is None or sec < start:
        return "before"
    return "fault" if end is None or sec < end else "after"


def mean(xs):
    xs = [x for x in xs if isinstance(x, float)]
    return statistics.fmean(xs) if xs else None


def pct(xs, q):
    xs = sorted(x for x in xs if isinstance(x, float))
    return xs[min(len(xs) - 1, int(q * len(xs)))] if xs else None


def f(v, digits=0):
    if isinstance(v, str):
        return v
    return "-" if v is None else f"{v:.{digits}f}"


def summarize(name, rows, start, end):
    out = []
    for ph in ("before", "fault", "after"):
        sel = [r for r in rows if phase(r["sec"], start, end) == ph]
        if not sel:
            continue
        # freezes = how much freezeCount grew in this phase, per direction
        freezes = 0
        for peer in {r["from"] for r in sel}:
            fc = [r["freezeCount"] for r in sel if r["from"] == peer]
            fc = [x for x in fc if isinstance(x, float)]
            # sum of increases only (the counter restarts if a peer connection is rebuilt)
            freezes += sum(max(0.0, y - x) for x, y in pairwise(fc))
        out.append({
            "strategy": name, "phase": ph,
            "send_kbps": mean([r["sendBitrate"] / 1000 for r in sel
                               if isinstance(r["sendBitrate"], float)]),
            "recv_height": pct([r["recvHeight"] for r in sel], 0.5),
            "recv_fps": mean([r["recvFps"] for r in sel]),
            "latency_p50": pct([r["latencyMs"] for r in sel], 0.5),
            "latency_p95": pct([r["latencyMs"] for r in sel], 0.95),
            "rtt_p95": pct([r["rttMs"] for r in sel], 0.95),
            "psnr": mean([r["psnr"] for r in sel]),
            # measured network side: receiver jitter (RFC 3550) and loss from the RTCP reports
            "jitter_p50": pct([r["jitterMs"] for r in sel], 0.5),
            "loss_pct": mean([r["loss"] * 100 for r in sel if isinstance(r["loss"], float)]),
            # received audio + a/v offset from the browsers' own stats (estimatedPlayoutTimestamp)
            "a_jitter_p50": pct([r.get("audioJitterMs") for r in sel], 0.5),
            "a_loss_pct": mean([r.get("audioLossPct") for r in sel]),
            "a_concealed_pct": mean([r.get("audioConcealedPct") for r in sel]),
            "av_p50": pct([r.get("avSyncMs") for r in sel], 0.5),
            "av_abs_p95": pct([abs(r["avSyncMs"]) for r in sel
                               if isinstance(r.get("avSyncMs"), float)], 0.95),
            "freezes": freezes,
        })  # fmt: skip
    return out


def reaction_times(rows, start, end, strategy=None):
    """seconds from fault start to the first step-down, and from fault end until the received
    picture is back to 720p (per direction, then the worst of the two).

    what counts as a step-down depends on who adapts:
      S0  never adapts on purpose --> "n/a" (a number here would only be chrome's own drift)
      S1  has no rung of ours --> the first sent frame height below the last one before the fault
      S2/S3  the first tick on a rung below 720p (rung > 0)
    """
    down, back = [], []
    for peer in {r["from"] for r in rows}:
        mine = [r for r in rows if r["from"] == peer]
        during = [r for r in mine if start is not None and r["sec"] >= start]
        if strategy == "S1" and start is not None:
            h = "sendHeight"
            before = [r[h] for r in mine if r["sec"] < start and isinstance(r[h], float)]
            ref = before[-1] if before else None
            drops = (r["sec"] - start for r in during
                     if ref is not None and isinstance(r[h], float) and r[h] < ref)  # fmt: skip
            hit = next(drops, None)
        else:
            hit = next((r["sec"] - start for r in during
                        if isinstance(r["rung"], float) and r["rung"] > 0), None)  # fmt: skip
        down.append(hit)
        ok = next((r["sec"] - end for r in mine
                   if end and r["sec"] >= end and r["recvHeight"] == 720.0), None)  # fmt: skip
        back.append(ok)
    worst = lambda xs: None if None in xs or not xs else max(xs)  # noqa: E731
    return ("n/a" if strategy == "S0" else worst(down)), worst(back)


def load_rx(strategy_dir, t0):
    """rx.csv from the python receiver (run_eval.py --rx), or [] if there is none"""
    path = strategy_dir / "rx.csv"
    if not path.exists():
        return []
    rows = []
    for r in csv.DictReader(path.open()):
        r = {k: (num(v) if num(v) is not None else v) for k, v in r.items()}
        r["sec"] = r["time"] - t0
        if r["sec"] >= 0:
            rows.append(r)
    return rows


def summarize_rx(name, rx, start, end):
    """per phase: measured end-to-end delay (barcode), measured a/v offset (flash vs beep, + =
    video behind audio), and what the receiver's own jitter buffer did"""
    out = []
    for ph in ("before", "fault", "after"):
        sel = [r for r in rx if phase(r["sec"], start, end) == ph and r["synced"] == 1.0]
        video = [r for r in sel if r["kind"] == "video"]
        audio = [r for r in sel if r["kind"] == "audio"]
        if not video:
            continue
        grew = lambda rows, k: sum(  # noqa: E731
            max(0.0, y - x) for x, y in pairwise([r[k] for r in rows if isinstance(r[k], float)])
        )
        av = [r["av_sync_ms"] for r in video]
        out.append({
            "strategy": name, "phase": ph,
            "e2e_p50": pct([r["e2e_ms"] for r in video], 0.5),
            "e2e_p95": pct([r["e2e_ms"] for r in video], 0.95),
            "av_p50": pct(av, 0.5),
            "av_abs_p95": pct([abs(x) for x in av if isinstance(x, float)], 0.95),
            "target_p50": pct([r["target_ms"] for r in video], 0.5),
            "rx_jitter_p50": pct([r["jitter_ms"] for r in video], 0.5),
            "late": grew(video, "late"),
            "concealed_ms": grew(audio, "concealed_ms"),
        })  # fmt: skip
    return out


def plot(run_dir, data):
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("matplotlib not installed, skipping plots (pip install matplotlib)")
        return
    panels = [
        ("sendBitrate", "send kb/s", 1 / 1000),
        ("sendRung", "rung (0 = 720p)", 1),
        ("recvHeight", "received height (px)", 1),
        ("recvFps", "received fps", 1),
        ("latencyMs", "est. latency (ms)", 1),
        ("psnr", "PSNR-lite (dB)", 1),
        ("avSyncMs", "A/V offset (ms)", 1),
    ]
    # one figure: a column per strategy, a row per metric; a->b only (send = a, receive = b)
    fig, axes = plt.subplots(len(panels), len(data), figsize=(4 * len(data), 2.2 * len(panels)),
                             sharex=True, sharey="row", squeeze=False)  # fmt: skip
    for col, (name, (rows, start, end, _)) in enumerate(sorted(data.items())):
        send = [r for r in rows if r["from"] == "a"]
        recv = [r for r in rows if r["from"] == "b"]
        for row, (key, label, scale) in enumerate(panels):
            ax = axes[row][col]
            src = send if key.startswith("send") else recv
            # the rung lives in the "rung" column (empty for S1, which has no rung of ours)
            field = "rung" if key == "sendRung" else key
            xs = [r["sec"] for r in src if isinstance(r.get(field), float)]
            ys = [r[field] * scale for r in src if isinstance(r.get(field), float)]
            if not xs:
                ax.text(0.5, 0.5, "n/a", transform=ax.transAxes, ha="center", color="#888")
            ax.plot(xs, ys, lw=1.4, color="#2a6fdb")
            if start is not None and (end or xs):
                ax.axvspan(start, end or xs[-1], color="#d9534f", alpha=0.12, lw=0)
            if row == 0:
                ax.set_title(name)
            if col == 0:
                ax.set_ylabel(label)
            ax.grid(alpha=0.3)
        axes[-1][col].set_xlabel("seconds (shaded = network broken)")
    fig.tight_layout()
    out = run_dir / "timeline.png"
    fig.savefig(out, dpi=130)
    print(f"wrote {out}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("run_dir", type=Path)
    parser.add_argument("--no-plots", action="store_true")
    args = parser.parse_args()

    data = {d.name: load(d) for d in sorted(args.run_dir.iterdir()) if (d / "faults.csv").exists()}
    if not data:
        raise SystemExit(f"no S*/faults.csv under {args.run_dir}")

    lines = [
        f"# {args.run_dir.name}",
        "",
        "| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms "
        "| RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    audio = [
        "",
        "Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, "
        "+ = video late)",
        "",
        "| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % "
        "| A/V offset p50 ms | abs A/V p95 ms |",
        "|---|---|---|---|---|---|---|",
    ]
    reactions = [
        "",
        "| strategy | first step-down after fault (s) | back to 720p after fault (s) |",
        "|---|---|---|",
    ]
    for name, (rows, start, end, _) in data.items():
        for s in summarize(name, rows, start, end):
            lines.append(
                f"| {s['strategy']} | {s['phase']} | {f(s['send_kbps'])} | {f(s['recv_height'])} "
                f"| {f(s['recv_fps'], 1)} | {f(s['latency_p50'])} / {f(s['latency_p95'])} "
                f"| {f(s['rtt_p95'])} | {f(s['jitter_p50'], 1)} | {f(s['loss_pct'], 1)} "
                f"| {f(s['psnr'], 1)} | {f(s['freezes'])} |"
            )
            audio.append(
                f"| {s['strategy']} | {s['phase']} | {f(s['a_jitter_p50'], 1)} "
                f"| {f(s['a_loss_pct'], 1)} | {f(s['a_concealed_pct'], 1)} | {f(s['av_p50'])} "
                f"| {f(s['av_abs_p95'])} |"
            )
        down, back = reaction_times(rows, start, end, name)
        reactions.append(f"| {name} | {f(down, 1)} | {f(back, 1)} |")
    rx_lines = []
    for name, (_rows, start, end, faults) in data.items():
        rx = load_rx(args.run_dir / name, float(faults[0]["wall"]))
        for s in summarize_rx(name, rx, start, end):
            if not rx_lines:
                rx_lines = [
                    "",
                    "Python receiver (rx.csv): measured end-to-end delay (barcode) and A/V offset "
                    "(flash vs beep, + = video late)",
                    "",
                    "| strategy | phase | e2e p50 / p95 ms | A/V offset p50 ms | abs A/V p95 ms "
                    "| buffer target p50 ms | jitter p50 ms | late frames | audio concealed ms |",
                    "|---|---|---|---|---|---|---|---|---|",
                ]
            rx_lines.append(
                f"| {s['strategy']} | {s['phase']} | {f(s['e2e_p50'])} / {f(s['e2e_p95'])} "
                f"| {f(s['av_p50'])} | {f(s['av_abs_p95'])} | {f(s['target_p50'])} "
                f"| {f(s['rx_jitter_p50'], 1)} | {f(s['late'])} | {f(s['concealed_ms'])} |"
            )
    text = "\n".join([*lines, *reactions, *audio, *rx_lines]) + "\n"
    (args.run_dir / "summary.md").write_text(text)
    print(text)
    if not args.no_plots:
        plot(args.run_dir, data)


if __name__ == "__main__":
    main()
