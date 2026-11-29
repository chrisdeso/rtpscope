"""aggregate.py --> one table over repeated runs: median [min-max] per strategy x phase.

    python scripts/aggregate.py runs/final-bw-1 runs/final-bw-2 runs/final-bw-3 --out results/bw.md

Every run folder is read exactly like analyze.py reads it (same phases, same metrics), then each
number is reported as the median over the runs with the min-max range next to it.
"""

import argparse
import importlib.util
import statistics
from pathlib import Path

_spec = importlib.util.spec_from_file_location("analyze", Path(__file__).with_name("analyze.py"))
analyze = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(analyze)

# (key in analyze.summarize(), column title, digits)
METRICS = [
    ("recv_fps", "recv fps", 1),
    ("freezes", "freezes", 0),
    ("recv_height", "recv height", 0),
    ("psnr", "PSNR-lite dB", 1),
    ("send_kbps", "send kb/s", 0),
    ("latency_p50", "latency p50 ms", 0),
    ("latency_p95", "latency p95 ms", 0),
    ("av_p50", "A/V p50 ms", 0),
]


def spread(values, digits):
    """median [min-max] of the numbers, '-' when there are none"""
    xs = [v for v in values if isinstance(v, int | float)]
    if not xs:
        return "-"
    mid = analyze.f(statistics.median(xs), digits)
    if len(xs) == 1:
        return mid
    return f"{mid} [{analyze.f(min(xs), digits)}-{analyze.f(max(xs), digits)}]"


def collect(run_dirs):
    """{(strategy, phase): {metric: [value per run]}} and {strategy: {"down"/"back": [...]}}"""
    table, reactions = {}, {}
    for run in run_dirs:
        for d in sorted(run.iterdir()):
            if not (d / "faults.csv").exists():
                continue
            rows, start, end, _ = analyze.load(d)
            for s in analyze.summarize(d.name, rows, start, end):
                cell = table.setdefault((d.name, s["phase"]), {})
                for key, _, _ in METRICS:
                    cell.setdefault(key, []).append(s[key])
            down, back = analyze.reaction_times(rows, start, end, d.name)
            r = reactions.setdefault(d.name, {"down": [], "back": []})
            r["down"].append(down)
            r["back"].append(back)
    return table, reactions


def render(run_dirs, table, reactions):
    phases = {"before": 0, "fault": 1, "after": 2}
    names = ", ".join(r.name for r in run_dirs)
    lines = [
        f"# {len(run_dirs)} runs: {names}",
        "",
        "median [min-max] over the runs",
        "",
        "| strategy | phase | " + " | ".join(t for _, t, _ in METRICS) + " |",
        "|---|---|" + "---|" * len(METRICS),
    ]
    for (name, ph), cell in sorted(table.items(), key=lambda kv: (kv[0][0], phases[kv[0][1]])):
        cells = [spread(cell[k], digits) for k, _, digits in METRICS]
        lines.append(f"| {name} | {ph} | " + " | ".join(cells) + " |")
    lines += [
        "",
        "| strategy | first step-down after fault (s) | back to 720p after fault (s) | runs |",
        "|---|---|---|---|",
    ]
    for name, r in sorted(reactions.items()):
        down = "n/a" if "n/a" in r["down"] else spread(r["down"], 1)
        missing = sum(1 for x in r["back"] if x is None)
        back = spread(r["back"], 1) + (f" ({missing} never)" if missing else "")
        lines.append(f"| {name} | {down} | {back} | {len(r['back'])} |")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("runs", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, help="write the markdown here too")
    args = parser.parse_args()
    table, reactions = collect(args.runs)
    if not table:
        raise SystemExit("no S*/faults.csv under the given folders")
    text = render(args.runs, table, reactions)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
