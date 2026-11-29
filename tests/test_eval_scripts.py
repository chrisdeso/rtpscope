# scripts/run_eval.py + scripts/analyze.py: the fault timings and the reaction-time rules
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
    # chrome needs ~27 s to ramp up to 720p, so nothing may break the network before 45 s
    for name, steps in run_eval.PROFILES.items():
        broken = [start for start, args, _ in steps if args]
        assert min(broken) >= 45, name
        # and every profile ends clean, with room to recover inside the default 125 s
        assert steps[-1][1] is None and steps[-1][0] <= 75, name


def rows(peer, ticks):
    # ticks: (sec, rung, sendHeight, recvHeight)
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
    # S1 has no rung (empty string in the csv), chrome lowers the sent height itself
    data = rows("a", [(44, "", 720.0, 720.0), (46, "", 720.0, 720.0), (48, "", 540.0, 540.0),
                      (77, "", 720.0, 720.0)])  # fmt: skip
    down, back = analyze.reaction_times(data, 45, 75, "S1")
    assert down == 3 and back == 2


def test_reaction_s2_uses_rung_and_worst_direction():
    data = rows("a", [(44, 0.0, 720.0, 720.0), (46, 1.0, 480.0, 720.0), (76, 0.0, 720.0, 720.0)])
    data += rows("b", [(44, 0.0, 720.0, 720.0), (47, 1.0, 480.0, 720.0), (78, 0.0, 720.0, 720.0)])
    assert analyze.reaction_times(data, 45, 75, "S2") == (2, 3)
