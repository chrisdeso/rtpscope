# final-loss

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 | before | 598 | 540 | 29.9 | 63 / 81 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 614 | 360 | 30.0 | 77 / 90 | 1 | 0.0 | 12.8 | 38.1 | 0 |
| S2 | after | 683 | 720 | 30.0 | 42 / 58 | 1 | 0.0 | 0.2 | 38.1 | 0 |
| S3 | before | 593 | 540 | 30.0 | 47 / 61 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 737 | 360 | 30.0 | 55 / 67 | 1 | 0.0 | 13.8 | 38.1 | 0 |
| S3 | after | 760 | 720 | 30.0 | 47 / 61 | 1 | 0.0 | 0.4 | 38.1 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S2 | 2.5 | 11.5 |
| S3 | 1.5 | 11.5 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S2 | before | 5.0 | 0.0 | 0.0 | -13 | 93 |
| S2 | fault | 5.0 | 7.6 | 5.8 | 15 | 48 |
| S2 | after | 5.0 | 0.0 | 0.0 | -8 | 36 |
| S3 | before | 4.0 | 0.0 | 0.0 | -8 | 69 |
| S3 | fault | 4.0 | 7.5 | 7.4 | 9 | 39 |
| S3 | after | 4.0 | 0.0 | 0.1 | -6 | 43 |
