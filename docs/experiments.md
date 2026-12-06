# Experiments and test bed

How the adaptation experiments and the test bed work. Back to the [README](../README.md). To rebuild the published results from the raw data, see [REPRODUCE.md](../REPRODUCE.md).

## Adaptation experiments

Each browser picks how it adapts its outgoing video on the join form (or `?strategy=S0..S3`):
S0 fixed 720p, S1 Chrome's own adaptation, S2 our 3-rung ladder driven by the bandwidth estimate,
S3 the ladder plus a rising-delay rule (RTT). Code: `src/rtpscope/call/static/adapt.js` (pure
`decide(state, stats, strategy)` + the 1-s `getStats` -> `setParameters` loop) and `quality.js`
(PSNR-lite on the test pattern's color bars). Every remote tile shows the live rung, the verdict and
the numbers (`hud.js`, toggled with the Stats button or S).

Reproduce the results (Linux, no sudo: runs in a private network namespace with `tc`):

```sh
node --test tests/                                   # decide() on made-up traces
.venv/bin/python scripts/run_eval.py all --profile bw --out runs/bw     # ~9 min, S0..S3
.venv/bin/python scripts/run_eval.py S2 --profile delay --out runs/delay  # also: loss, jitter
.venv/bin/python scripts/run_eval.py S3 --profile delay --out runs/delay
.venv/bin/python scripts/run_eval.py S2 --profile jitter --rx --out runs/rx-jitter  # python receiver
.venv/bin/python scripts/analyze.py runs/bw          # summary.md + timeline.png
.venv/bin/python scripts/aggregate.py runs/bw-1 runs/bw-2 runs/bw-3 --out results/bw.md  # n=3
.venv/bin/python scripts/architecture.py             # results/architecture.png
```

Profiles (all start clean, break the network at 45 s, are clean again at 75 s; 125 s per run):
`bw` = tbf 500 kbit/s, `delay` = netem delay 40 -> 240 ms in 5-s steps, `loss` = 8 % random loss,
`jitter` = netem delay 40 ms +-30 ms. `summary.md` has, per strategy and phase: send bitrate,
received height and fps, estimated latency, RTT, jitter, RTCP loss, PSNR-lite, freezes, reaction
times, and a second table with received audio jitter/loss/concealment and the A/V offset from
`estimatedPlayoutTimestamp`. With `--rx` the second peer is the python receiver below, and a third
table adds **measured** end-to-end delay (barcode) and A/V offset (flash vs beep).

The python receiver (`src/rtpscope/receiver/`, Caleb's work, ported from `python-receiver`) is an
aiortc peer that joins a room like a browser, plays frames through its own jitter buffer (playout
delay = p95 of the arrival spread + margin), puts audio and video on one clock with the RTCP
sender reports, and reads the test pattern at the output: the barcode gives end-to-end delay,
the flash square vs the 1 kHz beep gives the real A/V offset. Needs the `receiver` extra (in
`dev`); add `.[play]` for a window and speakers.

Harrison's testbed also runs without sudo inside a user namespace:

```sh
unshare -rn sh -c 'ip link set lo up; .venv/bin/python -m rtpscope.testbed.run --scenario delay-jitter \
  --chrome-arg=--allow-loopback-in-peer-connection \
  --chrome-arg=--disable-features=WebRtcHideLocalIpsWithMdns'
```

## Testbed
One command runs an experiment: it starts the call server, puts 2 headless Chromes in a call (test pattern + fake mic), breaks the network on a schedule, and writes every browser's WebRTC stats to one CSV. Standard library only, nothing extra to install. Needs Chrome or Chromium (`--chrome` or `RTPSCOPE_CHROME` if it isn't on PATH).
```sh
sudo -v                                                        # tc needs root, this caches your password
.venv/bin/python -m rtpscope.testbed.run --scenario loss-staircase
.venv/bin/python -m rtpscope.testbed.run --scenario baseline --no-netem   # mac, or no root
.venv/bin/python -m rtpscope.testbed.netem list                # profiles + scenarios
```
Output goes to `runs/<time>-<scenario>/` (gitignored):

| file | what |
|---|---|
| `stats.csv` | one row per browser (`side` A/B), stream and second. `type` is outbound-rtp, inbound-rtp, remote-inbound-rtp, remote-outbound-rtp or candidate-pair. Has bytes, packets, loss, jitter, RTT, fps, resolution, freezes, NACK/PLI, `quality_limitation_reason`, plus derived `bitrate_kbps`, `interval_loss_pct`, `jitter_buffer_ms`, and `net_step`/`net_desc` (what the fake network was doing then). `t_s` is on one clock for every browser. |
| `network.csv` | when each impairment step went on |
| `meta.json` | scenario, settings, Chrome version, row count |

Before the scenario clock starts, the runner waits (up to `--settle 45` s) for the video to finish ramping up. A new call starts around 270p and climbs for ~25 s while reporting `qualityLimitationReason=bandwidth` on a perfect network, and impairing during that ramp would mix the two up. `t_s = 0` is when the scenario starts.

Fault table (`analyze.py`, needs `pip install -e '.[analysis]'`):
```sh
.venv/bin/python -m rtpscope.testbed.analyze --latest      # or runs/<run id>
```
It adds these files to the run folder:

| file | what |
|---|---|
| `faults.csv` / `faults.md` | one row per quality drop on a video stream (`A->B` = A sends, B receives): when, what got worse (`fps 30->12, 720p->360p, 2 freeze(s)`), **blame** (network loss / network bandwidth / network delay-jitter / sender CPU / sender source / receiver), the numbers behind it, and whether that matches what netem was doing. The `.md` is ready to paste on a slide. |
| `timeline.png` | small multiples over time (bitrate, fps, resolution, loss, RTT, jitter buffer), with netem steps shaded and the drops labeled with their blame |
| `summary.csv` | medians per network step per stream, for a results table |
| `timeline.csv` | the joined per-second data the above come from (receiver + matching sender row) |

A drop is a second where received fps < 70% of the clean baseline, resolution goes down, bitrate falls below half, or a freeze starts, compared against the clean lead-in. Each second gets a cause from the same second and the one before, and a new drop starts when the cause changes. When several causes show up together, the network one wins (loss, then bandwidth, then delay), because it also explains the side effects. Thresholds are in `THRESHOLDS` at the top of `analyze.py`. Every verdict prints its evidence, so it can be checked by hand.

The fake network is Linux `tc netem` on loopback (both browsers run on one machine). Only UDP goes through it, so media, RTCP and STUN get impaired, but the signaling websocket (TCP) and DNS never do. Each packet goes through netem once per direction, so `delay_ms` is one way (RTT = 2x). It also hits any other localhost UDP on the machine during a run. Built-in scenarios start and end clean: `baseline`, `loss-staircase`, `bandwidth-staircase`, `delay-jitter`, `mixed`. `--scenario` also takes one profile name (held the whole run) or a JSON file:
```json
{"name": "burst", "duration_s": 60,
 "steps": [{"at_s": 0, "profile": "clean"},
           {"at_s": 20, "delay_ms": 50, "loss_pct": 8, "rate_kbit": 800},
           {"at_s": 40, "profile": "clean"}]}
```
On macOS, run `--no-netem` (clean runs only) or use a Linux VM. Windows isn't supported by the runner. `--chrome-arg=<flag>` passes extra flags to Chrome (repeatable). `--dry-run-netem` prints the `tc` commands without running them. If a run gets killed hard, `sudo .venv/bin/python -m rtpscope.testbed.netem clear` removes the impairment.

The call app has no testbed code in it. The runner injects a small script before the page loads that records each `RTCPeerConnection` and polls `getStats()`, then joins through the lobby form like a person would.
