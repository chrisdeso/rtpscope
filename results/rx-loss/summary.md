# final-rx-loss

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 | before | 228 | - | - | 0 / 1 | 1 | - | 0.0 | - | 0 |
| S2 | fault | 321 | - | - | 0 / 1 | 1 | - | 8.2 | - | 0 |
| S2 | after | 298 | - | - | 0 / 1 | 1 | - | 0.0 | - | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S2 | 0.5 | - |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S2 | before | - | - | - | - | - |
| S2 | fault | - | - | - | - | - |
| S2 | after | - | - | - | - | - |

Python receiver (rx.csv): measured end-to-end delay (barcode) and A/V offset (flash vs beep, + = video late)

| strategy | phase | e2e p50 / p95 ms | A/V offset p50 ms | abs A/V p95 ms | buffer target p50 ms | jitter p50 ms | late frames | audio concealed ms |
|---|---|---|---|---|---|---|---|---|
| S2 | before | 125 / 127 | 7 | 23 | 20 | 1.3 | 0 | 12 |
| S2 | fault | 616 / 1196 | 1 | 51 | 442 | 10.1 | 58 | 12291 |
| S2 | after | 869 / 1040 | 9 | 24 | 20 | 1.4 | 0 | 117 |
