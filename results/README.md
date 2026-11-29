# Final eval results (2026-11-29)

Code: runs made at commit d7b475f on `adapt/h1`. Later commits change only the HUD, plots, aggregation and docs, not what is measured. One laptop, 2 headless Chromium 153 (Playwright build) in a user network namespace, tc on loopback, 125 s per run: clean until 45 s, fault 45-75 s, clean after.

| folder | what |
|---|---|
| `bw-n3.md` | **headline table**: S0-S3 under a 500 kbit/s tbf cap, median [min-max] over 3 runs |
| `bw-1/`, `bw-2/`, `bw-3/` | each bw run: summary.md (incl. audio + A/V table) and timeline.png |
| `delay/`, `jitter/`, `loss/` | S2 vs S3, n=1: delay ramp 40->240 ms, netem delay 40 ms +-30 ms, 8 % loss |
| `rx-bw/`, `rx-jitter/`, `rx-loss/` | browser (S2) -> python receiver, n=1: measured e2e delay (barcode) and A/V offset (flash vs beep) |
| `testbed-delay-jitter/` | Harrison's testbed (`rtpscope.testbed.run --scenario delay-jitter`), fault table + confusion matrix |
| `architecture.png` | system figure (scripts/architecture.py) |

Rerun: `bw-2/S0` was redone (runs/final-bw-2b) because the laptop slept during the first attempt (CSV stopped after 69 s); every other run has ~125 s of rows with no gap over 2 s.
Caveats: in the rx runs the sender bitrate is held down by aiortc's own REMB estimate (~240 kb/s), so the 500 kbit cap barely binds in rx-bw; use rx runs for delay/sync only. Latency in the browser runs is an estimate (RTT/2 + jitter buffer); the measured e2e delay is in rx-*.
