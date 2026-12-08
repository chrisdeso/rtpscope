# Contributions log

One line per meaningful contribution (code, experiments, writing, review). Keep it current: the final report needs an exact division of labor.

| Date | Who | What | Link (PR/issue) |
|---|---|---|---|
| 2026-10-09 | Chris | Repo scaffold: CI, templates, milestones workflow | |
| 2026-10-24 | Chris | Call v1: aiohttp signaling server, browser client (mesh, test pattern, mic/cam), coturn TURN with HMAC logins, VPS deploy | PR #1 |
| 2026-11-11 | Caleb | Python receiver: joins a call room, own jitter buffer (adaptive playout delay) | `python-receiver@0c1b74f`, ported to `adapt/h1` 11/29 |
| 2026-11-11 | Caleb | A/V lip sync using RTCP sender reports | `python-receiver@0c1b74f`, ported 11/29 |
| 2026-11-11 | Caleb | Test pattern in the call page (barcode, flash, beep) + receiver that measures e2e delay and A/V offset; tests | `python-receiver@0c1b74f`, ported 11/29 |
| 2026-11-17 | Harrison | Testbed v1: netem fake network + scenarios, getStats logger (both sides to one CSV), headless Chrome runner, tests | |
| 2026-11-22 | Harrison | Testbed analysis: fault table (blame per quality drop + evidence + check against injected condition), timeline plots, per-step summary; settle phase before scenarios | |
| 2026-11-22 | Chris | H1 adaptation: S0-S3 strategies, 3-rung ladder + decide() with tests, stats CSV logging, PSNR-lite, no-sudo eval harness + analysis | `adapt/h1` |
| 2026-11-29 | Chris | Integration: merged the testbed, ported the receiver + pattern, jitter profile, --rx A/V-sync runs, audio + A/V stats, aggregation, figures, final eval runs | `adapt/h1` |
| 2026-12-07 | Chris | VPS monitoring: call metrics (who is in which room), admin kick/ban API + IP ban list, per-IP limits, join pushes to ntfy, tailnet-only exporters, fail2ban jails, dependency + apt vuln scans, Dependabot + security CI | `ops/vps-monitoring` |
