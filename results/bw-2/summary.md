# final-bw-2

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S0 | before | 705 | 720 | 30.0 | 43 / 72 | 1 | 0.0 | 0.0 | 38.5 | 0 |
| S0 | fault | 177 | 720 | 14.9 | 291 / 3543 | 879 | 16.0 | 3.3 | 38.5 | 16 |
| S0 | after | 595 | 720 | 29.0 | 167 / 297 | 1 | 0.0 | 0.0 | 38.5 | 0 |
| S1 | before | 625 | 720 | 29.9 | 41 / 58 | 1 | 0.0 | 0.0 | 35.9 | 0 |
| S1 | fault | 186 | 360 | 22.2 | 312 / 3539 | 883 | 9.0 | 7.0 | 36.6 | 9 |
| S1 | after | 551 | 540 | 30.0 | 178 / 272 | 1 | 1.0 | 0.1 | 35.4 | 0 |
| S2 | before | 585 | 540 | 29.8 | 48 / 69 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 167 | 180 | 27.3 | 373 / 486 | 888 | 3.0 | 2.2 | 28.3 | 4 |
| S2 | after | 475 | 360 | 30.0 | 178 / 286 | 1 | 0.0 | 0.0 | 34.4 | 0 |
| S3 | before | 587 | 540 | 30.0 | 43 / 63 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 174 | 180 | 27.9 | 343 / 491 | 826 | 2.0 | 1.2 | 28.4 | 5 |
| S3 | after | 482 | 480 | 30.0 | 190 / 311 | 1 | 0.0 | 0.0 | 34.0 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S0 | n/a | 0.5 |
| S1 | 10.5 | 48.5 |
| S2 | 1.9 | 35.5 |
| S3 | 2.0 | 33.5 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S0 | before | 5.0 | 0.0 | 0.0 | -16 | 61 |
| S0 | fault | 5.0 | 0.5 | 2.6 | -108 | 2938 |
| S0 | after | 5.0 | 0.0 | 0.0 | 52 | 132 |
| S1 | before | 5.0 | 0.0 | 0.0 | -14 | 66 |
| S1 | fault | 5.0 | 0.5 | 2.5 | -147 | 3833 |
| S1 | after | 5.0 | 0.1 | 0.1 | 56 | 118 |
| S2 | before | 5.0 | 0.0 | 0.0 | -14 | 67 |
| S2 | fault | 5.0 | 0.4 | 1.9 | -48 | 646 |
| S2 | after | 5.0 | 0.0 | 0.0 | 54 | 140 |
| S3 | before | 4.0 | 0.0 | 0.0 | -14 | 75 |
| S3 | fault | 5.0 | 0.3 | 2.2 | 5 | 883 |
| S3 | after | 4.0 | 0.0 | 0.0 | 61 | 104 |
