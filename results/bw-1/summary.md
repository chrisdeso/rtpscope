# final-bw-1

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S0 | before | 714 | 720 | 29.9 | 44 / 63 | 1 | 0.0 | 0.0 | 38.5 | 0 |
| S0 | fault | 176 | 720 | 12.8 | 318 / 3849 | 898 | 14.0 | 4.6 | 38.5 | 23 |
| S0 | after | 615 | 720 | 29.9 | 179 / 340 | 1 | 0.0 | 0.0 | 38.5 | 0 |
| S1 | before | 604 | 720 | 30.0 | 41 / 68 | 1 | 0.0 | 0.0 | 35.9 | 0 |
| S1 | fault | 174 | 360 | 22.5 | 400 / 949 | 897 | 8.0 | 4.5 | 32.6 | 8 |
| S1 | after | 514 | 360 | 29.8 | 221 / 311 | 1 | 0.0 | 0.1 | 33.9 | 0 |
| S2 | before | 600 | 540 | 29.9 | 47 / 68 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 167 | 180 | 28.7 | 359 / 428 | 818 | 1.0 | 2.2 | 28.3 | 6 |
| S2 | after | 474 | 480 | 30.0 | 165 / 283 | 1 | 0.0 | 0.5 | 33.6 | 0 |
| S3 | before | 588 | 540 | 30.0 | 37 / 58 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 164 | 180 | 26.3 | 409 / 492 | 869 | 2.0 | 3.3 | 28.4 | 4 |
| S3 | after | 497 | 480 | 30.1 | 155 / 333 | 1 | 0.0 | 0.0 | 34.1 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S0 | n/a | 0.5 |
| S1 | 8.5 | 48.5 |
| S2 | 2.2 | 34.5 |
| S3 | 1.9 | 31.5 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S0 | before | 2.0 | 0.0 | 0.0 | -15 | 72 |
| S0 | fault | 3.0 | 0.4 | 2.0 | -132 | 3933 |
| S0 | after | 2.0 | 0.1 | 0.1 | 61 | 122 |
| S1 | before | 4.0 | 0.0 | 0.0 | -16 | 60 |
| S1 | fault | 5.0 | 0.7 | 2.7 | -66 | 1137 |
| S1 | after | 4.0 | 0.2 | 0.2 | 65 | 103 |
| S2 | before | 4.0 | 0.0 | 0.0 | -8 | 66 |
| S2 | fault | 5.0 | 0.2 | 1.8 | -74 | 593 |
| S2 | after | 4.0 | 0.1 | 0.1 | 53 | 140 |
| S3 | before | 5.0 | 0.0 | 0.0 | -15 | 61 |
| S3 | fault | 5.0 | 0.7 | 2.6 | -70 | 739 |
| S3 | after | 5.0 | 0.0 | 0.0 | 56 | 203 |
