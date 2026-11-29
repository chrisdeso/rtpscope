"""architecture.py --> results/architecture.png, the system figure for the report and slides.

    python scripts/architecture.py [--out results/architecture.png]

Drawn from code (matplotlib boxes + arrows) so it stays in sync with the repo and needs no
drawing tool. Four paths: media (RTP), RTCP feedback (adaptation), signaling, stats -> CSV.
"""

import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# name --> (x, y, w, h, title, lines). units = figure-ish coordinates on a 16 x 9 canvas
# fmt: off
BOXES = {
    "a": (0.3, 4.6, 4.4, 3.9, "Browser A (sender)", [
        "camera + mic  or  test pattern",
        "  (bars, barcode, flash + beep)",
        "getUserMedia / canvas.captureStream",
        "RTCRtpSender  VP8 + Opus",
        "adapt.js: getStats -> decide()",
        "  -> setParameters(maxBitrate,",
        "     scaleResolutionDownBy)",
    ]),
    "b": (11.3, 4.6, 4.4, 3.9, "Browser B (receiver)", [
        "jitter buffer + A/V sync (Chrome)",
        "<video> tile + HUD (Stats)",
        "quality.js: PSNR-lite vs bars",
        "getStats: fps, freezes, jitter,",
        "  loss, playout A/V offset",
        "(B also sends to A: mesh,",
        "  up to 4 people per room)",
    ]),
    "rx": (11.3, 0.3, 4.4, 3.4, "Python receiver (aiortc)", [
        "own jitter buffer (p95 spread)",
        "RTCP SR -> one A/V clock",
        "barcode -> end-to-end delay",
        "flash vs beep -> measured A/V",
        "rx.csv",
    ]),
    "net": (5.6, 5.4, 4.8, 2.2, "network (tc in a netns)", [
        "tbf 500 kbit | netem delay",
        "| jitter 40+-30 ms | loss 8 %",
        "direct UDP, or relayed by coturn",
    ]),
    "srv": (5.6, 2.2, 4.8, 2.4, "call server (aiohttp)", [
        "rooms, WebSocket relay of",
        "SDP + ICE, TURN credentials",
        "--stats-dir: 1-s rows -> CSV",
    ]),
    "an": (0.3, 0.3, 4.4, 3.2, "analysis (scripts/)", [
        "run_eval.py: 2 headless Chromes,",
        "  fault on a timer, no sudo",
        "analyze.py / aggregate.py",
        "  -> summary.md, timeline.png",
        "testbed/: fault table + blame",
    ]),
}
# fmt: on

# (from, to, label, color, style)
ARROWS = [
    ("a", "net", "RTP/SRTP media", "#2a6fdb", "-"),
    ("net", "b", "", "#2a6fdb", "-"),
    ("net", "rx", "", "#2a6fdb", "-"),
    ("b", "a", "RTCP feedback (RR, BWE, RTT)", "#d9534f", "--"),
    ("a", "srv", "signaling (WS)", "#555", ":"),
    ("b", "srv", "stats {type: stats}", "#2e9e5b", ":"),
    ("srv", "an", "<room>.csv", "#2e9e5b", "-"),
    ("rx", "an", "rx.csv", "#2e9e5b", "-"),
]


def center(box, side):
    x, y, w, h = box[:4]
    return {
        "l": (x, y + h / 2), "r": (x + w, y + h / 2),
        "t": (x + w / 2, y + h), "b": (x + w / 2, y),
    }[side]  # fmt: skip


def anchors(src, dst):
    """pick the facing sides of two boxes"""
    (sx, sy, sw, _), (dx, dy, dw, _) = src[:4], dst[:4]
    if sx + sw <= dx:
        return center(src, "r"), center(dst, "l")
    if dx + dw <= sx:
        return center(src, "l"), center(dst, "r")
    return (center(src, "b"), center(dst, "t")) if sy > dy else (center(src, "t"), center(dst, "b"))


def draw(out):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.patches import FancyArrowPatch, FancyBboxPatch

    fig, ax = plt.subplots(figsize=(16, 9))
    ax.set_xlim(0, 16)
    ax.set_ylim(0, 9)
    ax.axis("off")
    for x, y, w, h, title, lines in BOXES.values():
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.05,rounding_size=0.15",
                                    fc="#f6f8fb", ec="#33415c", lw=1.4))  # fmt: skip
        ax.text(x + 0.15, y + h - 0.3, title, fontsize=13, weight="bold", va="top")
        body = "\n".join(lines)
        ax.text(x + 0.15, y + h - 0.8, body, fontsize=10.5, va="top", family="monospace")
    for src, dst, label, color, style in ARROWS:
        # the feedback arrow runs above the media path so the two don't overlap
        if (src, dst) == ("b", "a"):
            p0, p1 = (11.3, 8.1), (4.7, 8.1)
        else:
            p0, p1 = anchors(BOXES[src], BOXES[dst])
        ax.add_patch(FancyArrowPatch(p0, p1, arrowstyle="-|>", mutation_scale=16, color=color,
                                     lw=1.8, linestyle=style))  # fmt: skip
        if label:
            mx, my = (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2
            if (src, dst) == ("a", "net"):
                mx, my = 8.0, 4.8  # in the gap under the network box, clear of other arrows
                label = "blue = RTP/SRTP media"
            ax.text(mx, my + 0.15, label, fontsize=10, color=color, ha="center",
                    bbox={"fc": "white", "ec": "none", "pad": 1})  # fmt: skip
    ax.set_title("rtpscope: media, feedback, signaling and measurement paths", fontsize=15)
    out.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out, dpi=130, bbox_inches="tight")
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=ROOT / "results" / "architecture.png")
    print(f"wrote {draw(parser.parse_args().out)}")


if __name__ == "__main__":
    main()
