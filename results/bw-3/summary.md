# final-bw-3

| strategy | phase | send kb/s | recv height | recv fps | latency p50 / p95 ms | RTT p95 ms | jitter p50 ms | loss % | PSNR-lite dB | freezes |
|---|---|---|---|---|---|---|---|---|---|---|
| S0 | before | 709 | 720 | 30.0 | 48 / 65 | 1 | 0.0 | 0.0 | 38.5 | 0 |
| S0 | fault | 171 | 720 | 14.6 | 364 / 3098 | 876 | 11.0 | 4.4 | 37.4 | 16 |
| S0 | after | 542 | 720 | 27.0 | 150 / 320 | 1 | 0.0 | 0.0 | 38.4 | 0 |
| S1 | before | 601 | 720 | 30.0 | 41 / 59 | 1 | 0.0 | 0.0 | 35.9 | 0 |
| S1 | fault | 175 | 360 | 22.4 | 289 / 3889 | 890 | 9.0 | 3.2 | 36.3 | 16 |
| S1 | after | 534 | 540 | 30.1 | 174 / 296 | 1 | 0.0 | 0.0 | 35.7 | 0 |
| S2 | before | 592 | 540 | 29.9 | 37 / 57 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S2 | fault | 164 | 180 | 26.9 | 413 / 487 | 842 | 1.0 | 3.5 | 28.5 | 6 |
| S2 | after | 480 | 480 | 30.1 | 173 / 361 | 1 | 0.0 | 0.0 | 34.5 | 0 |
| S3 | before | 594 | 540 | 29.8 | 63 / 88 | 1 | 0.0 | 0.0 | 36.0 | 0 |
| S3 | fault | 174 | 180 | 27.0 | 390 / 461 | 866 | 2.0 | 4.5 | 28.0 | 4 |
| S3 | after | 472 | 480 | 30.1 | 179 / 303 | 1 | 0.0 | 0.0 | 34.2 | 0 |

| strategy | first step-down after fault (s) | back to 720p after fault (s) |
|---|---|---|
| S0 | n/a | 0.5 |
| S1 | 8.5 | 43.5 |
| S2 | 2.0 | 35.5 |
| S3 | 2.0 | 34.4 |

Audio and A/V sync from the browsers' stats (A/V = audio minus video playout timestamp, + = video late)

| strategy | phase | audio jitter p50 ms | audio loss % | audio concealed % | A/V offset p50 ms | abs A/V p95 ms |
|---|---|---|---|---|---|---|
| S0 | before | 5.0 | 0.0 | 0.0 | -12 | 65 |
| S0 | fault | 5.0 | 0.5 | 2.5 | -100 | 2483 |
| S0 | after | 5.0 | 0.0 | 0.0 | 49 | 175 |
| S1 | before | 4.0 | 0.0 | 0.0 | -16 | 65 |
| S1 | fault | 6.0 | 1.2 | 3.2 | -138 | 3480 |
| S1 | after | 4.0 | 0.0 | 0.0 | 50 | 144 |
| S2 | before | 5.0 | 0.0 | 0.0 | -21 | 64 |
| S2 | fault | 5.0 | 0.5 | 2.1 | -75 | 741 |
| S2 | after | 5.0 | 0.0 | 0.0 | 65 | 180 |
| S3 | before | 5.0 | 0.0 | 0.0 | -22 | 91 |
| S3 | fault | 5.0 | 0.4 | 1.9 | -75 | 609 |
| S3 | after | 5.0 | 0.0 | 0.0 | 51 | 158 |
