# Reproducing the results

Everything below runs without sudo on Linux with Python 3.11+ and Node 18+.

## 1. Install

```sh
cd rtpscope
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
```

`pyproject.toml` pins `cryptography` below 51. Version 51 breaks aiortc's DTLS handshake in the
python receiver, so the receiver test fails and `--rx` runs get no media.

## 2. Tests

```sh
.venv/bin/python -m pytest -q        # 75 passed, 1 skipped (browser e2e, opt-in)
node --test tests/*.mjs              # 39 passed
```

## 3. Rebuild the tables and figures from the raw data

The raw per-second stats behind `results/` are in `runs/`:

| results/ | raw data in runs/ | command |
|---|---|---|
| `bw-1/`, `bw-2/`, `bw-3/` | `final-bw-1`, `final-bw-2`, `final-bw-3` | `.venv/bin/python scripts/analyze.py runs/final-bw-1` (same for 2, 3) |
| `delay/`, `jitter/`, `loss/` | `final-delay`, `final-jitter`, `final-loss` | `.venv/bin/python scripts/analyze.py runs/final-delay` |
| `rx-bw/`, `rx-jitter/`, `rx-loss/` | `final-rx-bw`, `final-rx-jitter`, `final-rx-loss` | `.venv/bin/python scripts/analyze.py runs/final-rx-bw` |
| `bw-n3.md` | the three bw runs | `.venv/bin/python scripts/aggregate.py runs/final-bw-1 runs/final-bw-2 runs/final-bw-3 --out bw-n3.md` |
| `testbed-delay-jitter/` | `harrison/20261129-125307-delay-jitter` | `.venv/bin/python -m rtpscope.testbed.analyze runs/harrison/20261129-125307-delay-jitter` |
| `architecture.png` | none | `.venv/bin/python scripts/architecture.py` |

`analyze.py` writes `summary.md` and `timeline.png` into the run folder. Compare with
the copy in `results/`, for example `diff runs/final-bw-1/summary.md results/bw-1/summary.md`.
The output matches the shipped files byte for byte.

`final-bw-2/S0` is the rerun from `final-bw-2b` (the first attempt stopped when the laptop slept).

## 4. Run the call app

```sh
.venv/bin/python -m rtpscope.call.server      # open http://localhost:8087 in two tabs, same room
```

Tick "Send a test pattern instead of my camera" if there is no camera.

## 5. Record a new experiment (optional, needs Chromium)

```sh
npx playwright install chromium     # or a system chromium on PATH, or CHROME=/path/to/chrome
.venv/bin/python scripts/run_eval.py S2 --profile bw --out runs/new-bw   # about 2.5 min
.venv/bin/python scripts/analyze.py runs/new-bw
```

It runs inside `unshare -rn`, so `tc` works without sudo. New runs give similar numbers,
not identical ones, since the browsers' congestion control reacts to timing.
