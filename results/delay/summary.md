# final-delay

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 | before | 595 | 540 | 30.0 | 55 / 86 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 306 | 270 | 27.3 | 243 / 437 | 481 | 2.0 | 3.0 | 31.7 | 11 |
| S2 | after | 393 | 360 | 30.0 | 122 / 427 | 1 | 0.0 | 0.3 | 33.1 | 0 |
| S3 | before | 588 | 540 | 29.9 | 45 / 64 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 198 | 360 | 26.3 | 240 / 437 | 481 | 3.0 | 4.1 | 33.3 | 6 |
| S3 | after | 510 | 540 | 30.1 | 152 / 436 | 1 | 0.0 | 0.4 | 34.0 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S2 | 0.6 | - |
| S3 | 0.6 | 40.5 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S2 | before | 4.0 | 0.0 | 0.0 | -14 | 93 |
| S2 | fault | 4.0 | 2.0 | 2.0 | 28 | 136 |
| S2 | after | 4.0 | 0.4 | 0.1 | -25 | 263 |
| S3 | before | 4.0 | 0.0 | 0.0 | -9 | 69 |
| S3 | fault | 4.0 | 2.1 | 2.2 | 16 | 276 |
| S3 | after | 4.0 | 0.4 | 0.1 | -21 | 148 |
