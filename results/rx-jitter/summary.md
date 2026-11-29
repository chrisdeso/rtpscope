# final-rx-jitter

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 | before | 224 | - | - | 0 / 1 | 1 | - | 0.0 | - | 0 |
| S2 | fault | 86 | - | - | 40 / 64 | 128 | - | 0.0 | - | 0 |
| S2 | after | 31 | - | - | 0 / 1 | 1 | - | 0.0 | - | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S2 | 0.6 | - |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S2 | before | - | - | - | - | - |
| S2 | fault | - | - | - | - | - |
| S2 | after | - | - | - | - | - |

Python receiver (rx.csv): measured end-to-end delay (barcode) and A/V offset (flash vs beep, + = video late)

| strategy | phase | e2e p50 / p95 ms | A/V offset p50 ms | abs A/V p95 ms | buffer target p50 ms | jitter p50 ms | late frames | audio concealed ms |
|---|---|---|---|---|---|---|---|---|
| S2 | before | 114 / 116 | 3 | 21 | 20 | 1.6 | 0 | 20 |
| S2 | fault | 214 / 222 | 11 | 53 | 141 | 19.7 | 11 | 871 |
| S2 | after | 299 / 301 | 14 | 58 | 47 | 7.9 | 0 | 179 |
