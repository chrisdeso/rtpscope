# Call app

Reference for the signaling server and browser client. Back to the [README](../README.md).

Media goes browser to browser (mesh). The server only relays SDP and ICE candidates and hands out STUN/TURN settings.

- Without a camera, tick "Send a test pattern instead of my camera". The app also falls back to it when the camera fails.
- The dice button next to the room field picks a room named after a computer scientist, like `hopper-42` or `schulzrinne-17`.
- Class demo / hotspot, one command: `deploy/demo.sh` sets up the venv, a cert for this machine's LAN IP, local TURN (docker) and the server, then prints the URL. Re-run it after you switch networks. The manual steps are below.
- Another machine on the LAN: the camera needs HTTPS (or localhost). Make a throwaway cert (replace `<lan-ip>`), then open `https://<lan-ip>:8087` and click through the warning once per device:
  ```sh
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=rtpscope \
    -addext "subjectAltName=IP:<lan-ip>,DNS:localhost" -keyout certs/key.pem -out certs/cert.pem
  .venv/bin/python -m rtpscope.call.server --cert certs/cert.pem --key certs/key.pem
  ```
- Phones on Wi-Fi don't connect: run a local TURN server with `deploy/dev-turn.sh`. See "TURN on the LAN" in `deploy/README.md`.
- Hosted (HTTPS, STUN/TURN on a VPS): `deploy/hetzner/deploy.sh <ssh-host> <domain> --turn` from your laptop (add `--dry-run` first). See `deploy/hetzner/README.md`; the older one-box guide is `deploy/README.md`.
- Check that TURN works: add `?relay=1` to the URL. That forces all media through TURN.

### Config
| env | flag | meaning |
|---|---|---|
| `STUN_URL` | `--stun` (repeatable) | comma-separated STUN urls, e.g. `stun:call.example.com:3478` |
| `TURN_URL` | `--turn` (repeatable) | comma-separated TURN urls, needs `TURN_SECRET` |
| `TURN_SECRET` | env only | coturn `static-auth-secret`; logins are HMAC'd per join and expire after 12 h |

Shape of the file: `deploy/call.env.example`. With no STUN/TURN set, only same-network calls work.

### HTTP + websocket
| route | returns |
|---|---|
| `GET /` | the call page |
| `GET /health` | plain text, 200 when up |
| `GET /rooms` | `[{room, peers: [names], max, started}]`, the lobby's "Active meetings" (public, there's no auth) |
| `GET /ws` | signaling websocket, JSON messages below |

Client to server: `join{room, name}` (must be first), then `signal{to, data}`.
Server to client: `welcome{id, peers, iceServers}`, `peer-joined{id, name}`, `signal{from, data}`, `peer-left{id}`, `error{reason}`.
The newcomer sends the offers and everyone else only answers, so there's no glare. Mute and camera-off use `track.enabled`, so nothing renegotiates.

## Stats panel verdicts
Each remote tile runs `diagnose()` in `hud.js` once a second. The first rule that matches names the verdict, and network rules come first, as in the testbed's `analyze.py`, because loss also causes freezes and blur.

| verdict | fires when | example |
|---|---|---|
| Network (wire) | their video loses over 1% of packets, jitter passes 30 ms, estimated delay passes 150 ms, or they report loss on yours | `loss 5.7%` |
| Render (pixel) | freezes or dropped frames with loss under 1%, or PSNR under 33 dB at full 720p | `1 freeze` |
| Sender-limited | your encoder is CPU-bound, or their frame rate falls below 70% of its best on a clean network | `fps 12 of 30` |
| Adapting | your ladder stepped down, or the browser cut resolution for bandwidth | `bandwidth low · 360p` |

Rules based on frame rate, resolution and PSNR wait out the first 6 seconds, while the encoder is still ramping up. Thresholds live in `LIMITS` at the top of `hud.js`, and the tests in `tests/hud.test.mjs` cover each edge.
