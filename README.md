# rtpscope

A browser video call that tells you why it's stuttering. Every second it reads WebRTC's own stats and puts a verdict on each video tile: the network is losing or delaying packets, or a computer can't keep up with decoding and drawing the video. On the sending side, a small controller steps the video down a resolution ladder before the call freezes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/landing-dark.png">
  <img src="docs/img/landing-light.png" alt="The rtpscope landing page: the headline 'Calls that tell you why they stutter', a Join a call form with room and name, an Active meetings card, and a collapsed How a call works card.">
</picture>

Built with Python (aiohttp, aiortc) and plain JavaScript on top of the browser's WebRTC APIs. There's no frontend framework and no media server: video goes browser to browser, and the server only relays signaling.

## In a call

![A call through 8% packet loss. The stats panel on Grace's tile reads "Network, wire, loss 5.7%", and the event feed shows the sender dropping to 360p.](docs/img/network.png)

That's a real call run through 8% packet loss. The panel blames the network and lists the rules that fired, and the feed in the corner shows the sender stepping down to 360p. Every number in the panel opens a short explanation of what it measures, its normal range and the `getStats` field it comes from.

<p>
  <img src="docs/img/explain.png" width="49%" alt="A popover explaining jitter, with the current value, the normal range and the RFC 3550 source.">
  <img src="docs/img/path.png" width="49%" alt="The path popover: a direct UDP path, encrypted with SRTP and DTLS 1.3.">
</p>

## Results

We capped a call at 500 kbit/s for 30 s and compared four ways of handling it (median of 3 runs):

| strategy | fps during the cap | freezes | resolution | latency p95 | time to react |
|---|---|---|---|---|---|
| S0: always 720p | 14.6 | 16 | 720p | 3.5 s | never |
| S1: Chrome's built-in adaptation | 22.4 | 9 | 360p | 3.5 s | 8.5 s |
| **S2: our ladder** | **27.3** | **6** | 180p | **0.49 s** | **2.0 s** |
| S3: ladder + RTT rule | 27.0 | 4 | 180p | 0.49 s | 2.0 s |

Holding 720p halved the frame rate and let seconds of video queue up. Dropping resolution early kept the call moving. Our Python receiver measured 114 ms from the sender's canvas to the decoded frame on a clean link, and kept audio and video within 58 ms of each other (p95) in every run, including 8% loss.

Full tables and plots are in [`results/`](results/), and [REPRODUCE.md](REPRODUCE.md) rebuilds them from the raw data.

## How it works

```mermaid
flowchart LR
  A["Sender browser<br/>VP8 + Opus<br/>ladder controller"] -- "RTP / DTLS-SRTP" --> N["network<br/>(tc netem in tests)"]
  N --> B["Receiver browser<br/>stats panel, PSNR-lite"]
  N --> P["Python receiver (aiortc)<br/>own jitter buffer, A/V sync"]
  B -. "RTCP: loss, jitter, RTT" .-> A
  S["aiohttp server<br/>signaling, TURN logins,<br/>stats CSV"] <-. "WebSocket" .-> A
  S <-. "WebSocket" .-> B
```

- Adaptation (`adapt.js`): once a second, read `getStats()`, pick a rung (720p, 480p or 360p, each with a bitrate cap) and apply it with `RTCRtpSender.setParameters()`. One bad second steps down; climbing back needs several good ones in a row, and a failed climb doubles the wait.
- Verdicts (`hud.js`): ordered rules over loss, jitter, delay, freezes, dropped frames and the encoder's own `qualityLimitationReason`. Network rules go first, since loss also causes freezes and blur.
- Quality (`quality.js`): a cheap PSNR on the test pattern's color bars, computed in the browser on every tile.
- Python receiver (`receiver/`): an aiortc peer with an adaptive playout buffer and A/V sync from RTCP sender reports. It reads a barcode and a flash/beep pair out of the test pattern to measure real delay and lip sync.
- Test bed (`testbed/`, `scripts/run_eval.py`): headless Chrome peers in a private network namespace, with `tc` breaking the network on a schedule. No sudo needed.

## Quickstart

```sh
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/python -m rtpscope.call.server      # then open http://localhost:8087 in two tabs
```

Join the same room in both tabs. No camera? Tick "Send a test pattern instead of my camera". Needs Python 3.11+.

## More

| doc | what's in it |
|---|---|
| [docs/call-app.md](docs/call-app.md) | LAN and phone setup, TURN, config, HTTP and WebSocket API, verdict rules |
| [docs/experiments.md](docs/experiments.md) | adaptation strategies, network profiles, the test bed and its fault analysis |
| [docs/development.md](docs/development.md) | commands, tests, CI and the branch workflow |
| [REPRODUCE.md](REPRODUCE.md) | rebuild every published number from the raw run data |
| [deploy/hetzner/README.md](deploy/hetzner/README.md) | hosting it on a VPS with HTTPS and TURN |

## Team

Built for CS 4372 Multimedia Systems at Texas State University, Fall 2026, by Chris de Sousa (call app, adaptation, stats panel, evaluation), Harrison Crabb (test bed and fault analysis) and Caleb Webster (Python receiver, jitter buffer and A/V sync). Details in [CONTRIBUTIONS.md](CONTRIBUTIONS.md).
