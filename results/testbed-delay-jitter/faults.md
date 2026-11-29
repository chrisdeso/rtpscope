# Quality drops: 20261129-125307-delay-jitter

| stream | start_s | end_s | duration_s | symptoms | worst | blame | path | evidence | net_step | agrees | injected |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A->B | 17.0 | 42.0 | 26.0 | bitrate, resolution | 720p->180p, 385->93 kbit/s | network: bandwidth (sender backed off) | wire | bandwidth: bandwidth estimate 2247 -> 373 kbit/s, encoder limited by bandwidth; delay: rtt 1 -> 330 ms, jitter buffer 37 -> 245 ms | laggy + jittery | no | delay |
| B->A | 17.0 | 34.0 | 18.0 | bitrate, resolution | 720p->270p, 375->125 kbit/s | network: bandwidth (sender backed off) | wire | bandwidth: bandwidth estimate 2204 -> 393 kbit/s, encoder limited by bandwidth; delay: rtt 1 -> 327 ms, jitter buffer 51 -> 174 ms | laggy | no | delay |
| B->A | 43.0 | 50.0 | 8.0 | resolution | 720p->360p | network: bandwidth (sender backed off) | wire | bandwidth: bandwidth estimate 2204 -> 400 kbit/s, encoder limited by bandwidth; delay: rtt 1 -> 278 ms, jitter buffer 51 -> 278 ms | jittery | no | delay |

blame matched the injected network condition for 0/3 drops

## Confusion matrix (drops)

| injected \ blamed | bandwidth |
|---|---|
| delay | 3 |
