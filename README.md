# rtpscope

A browser video call that works out whose fault a bad call is. Either the network is losing or delaying packets (the wire path), or a computer is failing to decode and draw the video (the pixel path). rtpscope reads WebRTC's own stats every second and shows the answer on every tile.

![Two people in a call on a network with 8% packet loss. The stats panel on Grace's tile reads "Network, wire, loss 5.7%", and the event feed shows the sender dropping to 360p.](docs/img/network.png)

That screenshot is a real call run through 8% packet loss. The panel blames the network and lists every rule that fired. The feed in the corner shows the ladder stepping the video down to 360p in response.

CS 4372 Multimedia Systems, Texas State, Fall 2026. Owners per area are in `.github/CODEOWNERS`; who did what goes in `CONTRIBUTIONS.md`.

## In a call

Every label in the stats panel opens a short explanation: what the number measures, your current value, the normal range, and the `getStats` field it comes from. The badge in the top-left of each tile says how the two browsers reached each other (`direct`, `via NAT` or `relayed` through TURN), and clicking it shows the hops and the SRTP cipher in use.

<p>
  <img src="docs/img/explain.png" width="49%" alt="Dark theme. A popover over the stats panel explains jitter, with the current value, the normal range and the RFC 3550 source.">
  <img src="docs/img/path.png" width="49%" alt="The path popover: You to Them, a direct path over UDP, encrypted with SRTP and DTLS 1.3.">
</p>

The lobby has a "How a call works" card that explains signalling, ICE, DTLS-SRTP and adaptation. While a peer connects, their tile lists those steps as they happen, with the number of candidate addresses found. On a phone the controls shrink to icons and the panel keeps the four main numbers.

<p>
  <img src="docs/img/lobby.png" width="66%" alt="The lobby: join form, an empty Active meetings card, and the How a call works card open.">
  <img src="docs/img/mobile.png" width="30%" alt="Phone width, dark theme: two stacked tiles and the compact control bar.">
</p>

### Verdict rules
Each remote tile runs `diagnose()` in `hud.js` once a second. The first rule that matches names the verdict, and network rules come first, as in the testbed's `analyze.py`, because loss also causes freezes and blur.

| verdict | fires when | example |
|---|---|---|
| Network (wire) | their video loses over 1% of packets, jitter passes 30 ms, estimated delay passes 150 ms, or they report loss on yours | `loss 5.7%` |
| Render (pixel) | freezes or dropped frames with loss under 1%, or PSNR under 33 dB at full 720p | `1 freeze` |
| Sender-limited | your encoder is CPU-bound, or their frame rate falls below 70% of its best on a clean network | `fps 12 of 30` |
| Adapting | your ladder stepped down, or the browser cut resolution for bandwidth | `bandwidth low · 360p` |

Rules based on frame rate, resolution and PSNR wait out the first 6 seconds, while the encoder is still ramping up. Thresholds live in `LIMITS` at the top of `hud.js`, and the tests in `tests/hud.test.mjs` cover each edge.

## Status
| area | code | state |
|---|---|---|
| Call (conferencing app) | `src/rtpscope/call/` | v1 works: browser mesh call, up to 10 per room, STUN/TURN, VPS deploy, in-call WebRTC explanations |
| Adaptation | `src/rtpscope/call/static/adapt.js` | S0-S3, 3-rung ladder, live HUD (Stats button), stats CSV |
| Buffering + sync | `src/rtpscope/receiver/` | python receiver: own jitter buffer, RTCP-SR A/V sync, measured e2e delay + A/V offset |
| Quality | `src/rtpscope/call/static/quality.js` | PSNR-lite against the test pattern's bars |
| Correlation (whose fault) | `src/rtpscope/testbed/analyze.py` | fault table, blame per drop, confusion matrix |
| Test harness | `src/rtpscope/testbed/` | v1 works: fake network (netem), browsers in a call, both sides' stats in one CSV |

## Quickstart
Python 3.11+ (CI and the VPS use 3.12).
```sh
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/pre-commit install                 # ruff lint + format on every commit
.venv/bin/python -m rtpscope.call.server     # http://localhost:8087, two tabs, same room
```
`pyproject.toml` lists what the code imports today (aiohttp plus dev tools). `requirements.txt` is the planned full stack (aiortc, av, opencv, scapy and so on). Install it with `.venv/bin/pip install -r requirements.txt` when your area needs it, and move a package into `pyproject.toml` once code imports it.

## Commands
| what | command |
|---|---|
| tests | `.venv/bin/pytest -q` |
| lint / format | `.venv/bin/ruff check . && .venv/bin/ruff format --check .` |
| types | `.venv/bin/basedpyright` |
| everything CI runs | `.venv/bin/pre-commit run --all-files && .venv/bin/pytest -q` |
| call server | `.venv/bin/python -m rtpscope.call.server [--host 0.0.0.0] [--port 8087] [--cert pem --key pem]` |
| experiment | `.venv/bin/python -m rtpscope.testbed.run --scenario loss-staircase` (see Testbed) |
| fault table + plots | `.venv/bin/python -m rtpscope.testbed.analyze --latest` (or a run folder) |
| browser e2e test | `RTPSCOPE_E2E=1 .venv/bin/pytest -q tests/test_testbed.py` (needs Chrome) |
| js tests | `node --test tests/` |
| H1 eval run | `.venv/bin/python scripts/run_eval.py all --profile bw` (see Adaptation) |
| python receiver | `.venv/bin/python -m rtpscope.receiver --room lab [--no-video --no-audio --csv runs/rx.csv]` |

Editor LSP: `.venv/bin/basedpyright-langserver` and `.venv/bin/ruff server`. `pyproject.toml` already points them at `.venv`.

## Layout
```
src/rtpscope/call/server.py     signaling server (aiohttp): rooms, websocket relay, turn logins
src/rtpscope/call/static/       browser client: call.js (webrtc), adapt.js (ladder), quality.js (PSNR-lite),
                                pattern.js (barcode/flash/beep), hud.js (stats panel), learn.js (teaching copy),
                                explain.js (popovers), index.html, style.css, stats.css
src/rtpscope/receiver/          python receiver (aiortc): jitter buffer, a/v sync, pattern reader
scripts/                        run_eval.py, analyze.py, aggregate.py, architecture.py, throttle.sh
src/rtpscope/testbed/           fake network (netem.py), stats logger (stats.py), chrome driver, runner
tests/                          pytest (*.py) and node:test (*.test.mjs)
deploy/                         vps install (setup.sh, caddy, coturn, systemd), dev-turn.sh, deploy/README.md
deploy/hetzner/                 hetzner deploy from your laptop: deploy.sh <host> <domain> --turn (see its README)
certs/                          local tls certs, gitignored
docs/meetings/                  meeting notes and decisions (ADRs)
docs/img/                       README screenshots
docs/webrtc-audit.md            WebRTC audit and in-call teaching ideas
```

## Call app
Media goes browser to browser (mesh). The server only relays SDP and ICE candidates and hands out STUN/TURN settings.

- Without a camera, tick "Send a test pattern instead of my camera". The app also falls back to it when the camera fails.
- The dice button next to the room field picks a room named after a computer scientist, like `hopper-42` or `schulzrinne-17`.
- Class demo / hotspot, one command: `deploy/demo.sh` sets up the venv, a cert for this machine's LAN IP, local TURN (docker) and the server, then prints the URL. Re-run it after you switch networks. The manual steps are below.
- Another machine on the LAN: the camera needs HTTPS (or localhost). Make a throwaway cert (replace `<lan-ip>`), then open `https://<lan-ip>:8087` and click through the warning once per device:
  ```sh
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=rtpscope \
    -addext "subjectAltName=IP:<lan-ip>,DNS:localhost" -keyout certs/key.pem -out certs/cert.pem
  .venv/bin/python -m rtpscope.call.server --cert certs/cert.pem --key certs/key.pem
  ```
- Phones on Wi-Fi don't connect: run a local TURN server with `deploy/dev-turn.sh`. See "TURN on the LAN" in `deploy/README.md`.
- Hosted (HTTPS, STUN/TURN on a VPS): `deploy/hetzner/deploy.sh <ssh-host> <domain> --turn` from your laptop (add `--dry-run` first). See `deploy/hetzner/README.md`; the older one-box guide is `deploy/README.md`.
- Check that TURN works: add `?relay=1` to the URL. That forces all media through TURN.

### Config
| env | flag | meaning |
|---|---|---|
| `STUN_URL` | `--stun` (repeatable) | comma-separated STUN urls, e.g. `stun:call.example.com:3478` |
| `TURN_URL` | `--turn` (repeatable) | comma-separated TURN urls, needs `TURN_SECRET` |
| `TURN_SECRET` | env only | coturn `static-auth-secret`; logins are HMAC'd per join and expire after 12 h |

Shape of the file: `deploy/call.env.example`. With no STUN/TURN set, only same-network calls work.

### HTTP + websocket
| route | returns |
|---|---|
| `GET /` | the call page |
| `GET /health` | plain text, 200 when up |
| `GET /rooms` | `[{room, peers: [names], max, started}]`, the lobby's "Active meetings" (public, there's no auth) |
| `GET /ws` | signaling websocket, JSON messages below |

Client to server: `join{room, name}` (must be first), then `signal{to, data}`.
Server to client: `welcome{id, peers, iceServers}`, `peer-joined{id, name}`, `signal{from, data}`, `peer-left{id}`, `error{reason}`.
The newcomer sends the offers and everyone else only answers, so there's no glare. Mute and camera-off use `track.enabled`, so nothing renegotiates.

## Adaptation (H1) and experiments

Each browser picks how it adapts its outgoing video on the join form (or `?strategy=S0..S3`):
S0 fixed 720p, S1 Chrome's own adaptation, S2 our 3-rung ladder driven by the bandwidth estimate,
S3 the ladder plus a rising-delay rule (RTT). Code: `src/rtpscope/call/static/adapt.js` (pure
`decide(state, stats, strategy)` + the 1-s `getStats` -> `setParameters` loop) and `quality.js`
(PSNR-lite on the test pattern's color bars). Every remote tile shows the live rung, the verdict and
the numbers (`hud.js`, toggled with the Stats button or S).

The raw data behind `results/` ships in `runs/final-*` in the submission zip. `REPRODUCE.md` maps each results folder to its data and the command that rebuilds it.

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

## Workflow and rules
- `main` is always demoable and protected. Branch as `<area>/<short-desc>`, open draft PRs early, `Closes #N`.
- Conventional Commits for PR titles (`feat(call): ...`). PRs are squash merged, need 1 approving review, and CI (ruff, pytest and the node tests) must pass. Exception: merge PRs that bring in a teammate's commits with a merge commit, so their authorship survives.
- Log your work in `CONTRIBUTIONS.md`.
- Never commit pcaps, recordings, `runs/`, `.env` or `*.env`, keys or certs, or real IPs (use 192.0.2.x / 198.51.100.x / 203.0.113.x). `.gitignore` covers most of these.
- AI assistants: read this file, `CONTRIBUTING.md` and the module you're touching. Run the "everything CI runs" command before you call something done.
