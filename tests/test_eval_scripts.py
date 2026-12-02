import importlib.util
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    return mod


run_eval = load("run_eval")
analyze = load("analyze")


def test_faults_start_after_chrome_warmup():
    for name, steps in run_eval.PROFILES.items():
        broken = [start for start, args, _ in steps if args]
        assert min(broken) >= 45, name
        assert steps[-1][1] is None and steps[-1][0] <= 75, name


def rows(peer, ticks):
    return [
        {"from": peer, "sec": float(s), "rung": rung, "sendHeight": sh, "recvHeight": rh}
        for s, rung, sh, rh in ticks
    ]


def test_reaction_s0_is_not_applicable():
    data = rows("a", [(40, 0.0, 720.0, 720.0), (50, 0.0, 360.0, 360.0), (80, 0.0, 720.0, 720.0)])
    down, back = analyze.reaction_times(data, 45, 75, "S0")
    assert down == "n/a" and back == 5
    assert analyze.f(down) == "n/a"


def test_reaction_s1_uses_first_send_height_drop():
    data = rows("a", [(44, "", 720.0, 720.0), (46, "", 720.0, 720.0), (48, "", 540.0, 540.0),
                      (77, "", 720.0, 720.0)])  # fmt: skip
    down, back = analyze.reaction_times(data, 45, 75, "S1")
    assert down == 3 and back == 2


def test_reaction_s2_uses_rung_and_worst_direction():
    data = rows("a", [(44, 0.0, 720.0, 720.0), (46, 1.0, 480.0, 720.0), (76, 0.0, 720.0, 720.0)])
    data += rows("b", [(44, 0.0, 720.0, 720.0), (47, 1.0, 480.0, 720.0), (78, 0.0, 720.0, 720.0)])
    assert analyze.reaction_times(data, 45, 75, "S2") == (2, 3)


def test_jitter_profile_is_injected_with_netem():
    steps = run_eval.PROFILES["jitter"]
    assert any(args and args.startswith("netem delay") and len(args.split()) == 4
               for _, args, _ in steps)  # fmt: skip


def test_rx_summary_per_phase(tmp_path):
    from rtpscope.receiver.player import FIELDS

    lines = [",".join(FIELDS)]
    for sec in range(0, 90):
        fault = 45 <= sec < 75
        e2e, av, late = (220, 30, sec - 44) if fault else (120, 10, 0 if sec < 45 else 31)
        lines.append(f"{1000 + sec},a,audio,1,{sec},0,,{sec * 2},40,30,2,,{av},")
        lines.append(f"{1000 + sec},a,video,1,{sec},{late},0,,50,20,1,2,{av},{e2e}")
    (tmp_path / "rx.csv").write_text("\n".join(lines) + "\n")
    rx = analyze.load_rx(tmp_path, 1000.0)
    phase_dict = {s["phase"]: s for s in analyze.summarize_rx("S2", rx, 45, 75)}
    assert phase_dict["before"]["e2e_p50"] == 120 and phase_dict["fault"]["e2e_p50"] == 220
    assert phase_dict["fault"]["av_p50"] == 30 and phase_dict["after"]["av_abs_p95"] == 10
    assert phase_dict["fault"]["late"] == 29


aggregate = load("aggregate")


def fake_run(root, fps_in_fault):
    d = root / "S2"
    d.mkdir(parents=True)
    t0 = 1000.0
    (d / "faults.csv").write_text(
        "wall,second,label,tc\n"
        f"{t0},0,clean,\n{t0 + 45},45,500kbit,tbf rate 500kbit\n{t0 + 75},75,clean,\n"
    )
    cols = ["wall", "from", "rung", "sendHeight", "recvHeight", "recvFps", "freezeCount",
            "sendBitrate", "latencyMs", "rttMs", "psnr", "jitterMs", "loss"]  # fmt: skip
    lines = [",".join(cols)]
    for sec in range(1, 120):
        fault = 45 <= sec < 75
        rung, h, fps = (2, 360, fps_in_fault) if fault else (0, 720, 30)
        lines.append(f"{t0 + sec},a,{rung},{h},{h},{fps},0,300000,50,20,38,1,0")
    (d / "S2.csv").write_text("\n".join(lines) + "\n")


def test_aggregate_reports_median_and_range(tmp_path):
    runs = []
    for i, fps in enumerate((24, 27, 29)):
        fake_run(tmp_path / f"r{i}", fps)
        runs.append(tmp_path / f"r{i}")
    table, reactions = aggregate.collect(runs)
    assert table[("S2", "fault")]["recv_fps"] == [24, 27, 29]
    text = aggregate.render(runs, table, reactions)
    assert "| S2 | fault | 27.0 [24.0-29.0] |" in text
    assert "| S2 | 0.0 [0.0-0.0] | 0.0 [0.0-0.0] | 3 |" in text


def test_timeline_plot_has_rung_and_av_panels(tmp_path):
    fake_run(tmp_path, 25)
    data_dict = {"S2": analyze.load(tmp_path / "S2")}
    analyze.plot(tmp_path, data_dict)
    assert (tmp_path / "timeline.png").stat().st_size > 10_000


def test_architecture_figure_renders(tmp_path):
    out = load("architecture").draw(tmp_path / "architecture.png")
    assert out.stat().st_size > 20_000
