# final-jitter

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S2 | before | 589 | 540 | 29.9 | 37 / 65 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 378 | 270 | 29.6 | 112 / 166 | 128 | 17.0 | 4.9 | 30.7 | 0 |
| S2 | after | 333 | 360 | 29.7 | 113 / 155 | 1 | 0.0 | 0.1 | 34.3 | 0 |
| S3 | before | 589 | 540 | 29.9 | 49 / 79 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 431 | 360 | 29.6 | 123 / 158 | 123 | 17.0 | 3.2 | 33.9 | 0 |
| S3 | after | 590 | 720 | 30.0 | 111 / 152 | 1 | 0.0 | 0.0 | 37.1 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S2 | 0.6 | - |
| S3 | 0.5 | 30.5 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S2 | before | 4.0 | 0.0 | 0.0 | -15 | 56 |
| S2 | fault | 16.0 | -0.0 | 0.2 | -5 | 61 |
| S2 | after | 4.0 | 0.1 | 0.1 | -6 | 98 |
| S3 | before | 4.0 | 0.0 | 0.0 | -11 | 61 |
| S3 | fault | 15.0 | -0.0 | 0.2 | 1 | 41 |
| S3 | after | 4.0 | 0.0 | 0.0 | -7 | 59 |
