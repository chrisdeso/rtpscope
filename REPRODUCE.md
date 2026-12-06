# Reproducing our results

Needs Linux, Python 3.11 or newer and Node 22 or newer. Nothing here needs sudo.

## Install

```sh
cd rtpscope
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
```

Note: `cryptography` is pinned below 51 in `pyproject.toml`. 51 broke aiortc for us
(the Python receiver never got media).

## Tests

```sh
.venv/bin/python -m pytest -q     # 75 passed, 1 skipped
node --test tests/*.mjs           # 39 passed
```

The skipped test is the browser end-to-end one. Set `RTPSCOPE_E2E=1` to run it.

## Rebuild the tables and plots

The raw stats from our final runs are in `runs/final-*`. To rebuild one:

```sh
.venv/bin/python scripts/analyze.py runs/final-bw-1
diff runs/final-bw-1/summary.md results/bw-1/summary.md   # should print nothing
```

Same for `final-bw-2`, `final-bw-3`, `final-delay`, `final-jitter`, `final-loss`,
`final-rx-bw`, `final-rx-jitter` and `final-rx-loss`.

The three-run bandwidth table (`results/bw-n3.md`):

```sh
.venv/bin/python scripts/aggregate.py runs/final-bw-1 runs/final-bw-2 runs/final-bw-3 --out bw-n3.md
```

The test bed fault-attribution run (`results/testbed-delay-jitter/`):

```sh
.venv/bin/python -m rtpscope.testbed.analyze runs/harrison/20261129-125307-delay-jitter
```

`final-bw-2/S0` was redone because the laptop went to sleep during the first try
(that one is `final-bw-2b`).

## Run the call

```sh
.venv/bin/python -m rtpscope.call.server
```

Open http://localhost:8087 in two tabs and join the same room. If you don't have a
camera, tick "Send a test pattern instead of my camera".

## Record a new run (optional)

Needs Chromium (`npx playwright install chromium`, or set `CHROME=/path/to/chrome`).

```sh
.venv/bin/python scripts/run_eval.py S2 --profile bw --out runs/new-bw   # ~2.5 min
.venv/bin/python scripts/analyze.py runs/new-bw
```

The script runs itself inside `unshare -rn`, so `tc` works without root. Expect numbers
close to ours but not identical; Chrome's congestion control is timing-dependent.
