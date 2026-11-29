# Deploying rtpscope on Hetzner Cloud

One small VPS runs everything: the call server (signaling and the web page only; media goes browser to browser), Caddy for HTTPS, and coturn for STUN/TURN. This folder is a self-contained version of `deploy/` with a dedicated service user and a `setup.sh` that clones the repo itself.

| file | installed as |
|---|---|
| `setup.sh` | run once as root, safe to re-run |
| `rtpscope-call.service` | `/etc/systemd/system/rtpscope-call.service` (runs as user `rtpscope`) |
| `Caddyfile` | `/etc/caddy/Caddyfile` (HTTPS reverse proxy to `127.0.0.1:8087`) |
| `turnserver.conf` | `/etc/turnserver.conf` (coturn, mode 640, holds the secret) |
| generated | `/etc/rtpscope/call.env`: `STUN_URL`, `TURN_URL`, `TURN_SECRET`, `CALL_ARGS` |

## What you fill in

| what | where | example |
|---|---|---|
| **host**: the server's public IPv4 | Hetzner console after step 1 | `203.0.113.7` |
| **user** you SSH in as | Hetzner image default | `root` (setup creates the `rtpscope` service user itself) |
| **domain** | `DOMAIN=` when running setup.sh | `call.example.com`, or `203-0-113-7.sslip.io` if you have no domain |
| **DNS A record** | your DNS provider | `call.example.com  A  203.0.113.7` (TTL 300). Add an AAAA record only if you also want IPv6 |
| optional: branch | `BRANCH=` | `main` (default). Use `adapt/h1` to deploy before the PR is merged |
| optional: stats logging | `CALL_ARGS=` | `--stats-dir /var/lib/rtpscope/stats` writes every call's 1-s stats to CSV |

## Step by step

1. **Create the server.** Hetzner Cloud console → Add server → location near Texas (Ashburn `ash` or Hillsboro `hil`) → **Ubuntu 24.04** → the smallest shared x86 plan (CPX11 or CX22 is plenty; the server never touches media unless TURN relays it) → add your SSH public key (`~/.ssh/hetzner.pub`) → create. Note the IPv4.
2. **Firewall (optional).** If you attach a Hetzner Cloud Firewall, allow inbound: 22/tcp, 80/tcp, 443/tcp, 443/udp, 3478/tcp+udp, 49160-49260/udp. Otherwise `ufw` on the box (set up by `setup.sh`) is enough.
3. **DNS.** Create the A record for your domain → server IPv4. Wait until `dig +short call.example.com` prints the IP. With no domain, skip this and use `DOMAIN=<ip-with-dashes>.sslip.io`: it resolves to that IP with no setup and still gets a real Let's Encrypt certificate.
4. **Install.**
   ```sh
   ssh -i ~/.ssh/hetzner root@203.0.113.7
   apt-get update && apt-get install -y git
   git clone https://github.com/chrisdeso/rtpscope.git /opt/rtpscope
   DOMAIN=call.example.com BRANCH=main /opt/rtpscope/deploy/hetzner/setup.sh
   ```
   It installs python3-venv, git, caddy, coturn and ufw; creates the `rtpscope` system user; checks out `BRANCH` into `/opt/rtpscope`; builds the venv; writes `/etc/rtpscope/call.env` with a random TURN secret; renders coturn, Caddy and systemd configs; opens the firewall; and checks `/health`.
5. **Open** `https://call.example.com`. The first load can take about 30 s while Caddy gets the certificate.
6. **Check TURN.** Open `https://call.example.com/?room=test&relay=1` on two devices (for example a phone on cellular and a laptop). `relay=1` forces media through coturn: if video shows up, TURN works.

## Ports

| port | proto | who | why |
|---|---|---|---|
| 22 | tcp | sshd | admin (`SSH_PORT=` if you moved it) |
| 80 | tcp | Caddy | Let's Encrypt HTTP challenge + redirect to HTTPS |
| 443 | tcp (+udp for HTTP/3) | Caddy | the page and the `/ws` signaling WebSocket |
| 3478 | udp + tcp | coturn | STUN (finding your public address) and TURN |
| 49160-49260 | udp | coturn | TURN relay ports, one per relayed stream; must match `min-port`/`max-port` |

The call server itself listens only on `127.0.0.1:8087`.

## Is TURN required?

Not for most calls, but yes for a reliable demo. WebRTC first tries a direct path between the browsers, using STUN to learn each side's public address. That works across most home routers and phone hotspots. It fails when either side is behind a **symmetric NAT** or a network that blocks peer-to-peer UDP, which is common on carrier-grade NAT (some cellular), corporate and campus Wi-Fi. Then the only path is a relay, which is what TURN does, so coturn is included and configured.

- Logins are minted per join by `server.py` (HMAC-SHA1 of `TURN_SECRET`, 12-h expiry, coturn `use-auth-secret`), so the secret never reaches a browser.
- The relay refuses private and loopback peers (`denied-peer-ip`), so it can't be used to reach the VPS's internal network.
- Relayed calls send their media through the VPS and count against the plan's traffic (Hetzner includes 20 TB/month, far more than a class needs).

**TURN over TLS (not set up).** Networks that only allow outbound 443/tcp need `turns:` on 443 or 5349 with a certificate. It isn't configured here because coturn would have to read the certificate Caddy manages and reload it on renewal. If the campus network blocks 3478, the quickest workaround for the demo is a phone hotspot.

## Environment variables

| var | set by | used by | meaning |
|---|---|---|---|
| `STUN_URL` | setup.sh | call server | comma-separated STUN URLs handed to every browser on join |
| `TURN_URL` | setup.sh | call server | comma-separated TURN URLs (udp + tcp on 3478) |
| `TURN_SECRET` | setup.sh (generated once, kept on re-runs) | call server + coturn (`static-auth-secret`) | shared HMAC secret for TURN logins |
| `CALL_ARGS` | setup.sh from `CALL_ARGS=` | systemd unit | extra server flags, empty by default |
| `DOMAIN`, `BRANCH`, `REPO_URL`, `APP_DIR`, `APP_USER`, `SSH_PORT`, `PUBLIC_IP`, `SKIP_UFW` | you, when running setup.sh | setup.sh only | see the header of `setup.sh` |

## Update, logs, undo

```sh
# new code on the branch --> pull, reinstall, restart (keeps the secret)
DOMAIN=call.example.com /opt/rtpscope/deploy/hetzner/setup.sh
journalctl -u rtpscope-call -f   # joins / leaves
journalctl -u coturn -f          # TURN allocations, 401/403s
journalctl -u caddy -f           # certificates, proxy errors
systemctl disable --now rtpscope-call coturn caddy   # take it down
```

Notes: rooms have no authentication, and the lobby's "Active meetings" list shows every live room to anyone who opens the page. Treat the URL as the thing to keep private, and delete the server after the presentation if you don't need it.

## Checked locally (no server yet)

- `bash -n` and `shellcheck` on `setup.sh`: clean.
- `systemd-analyze verify` on the unit with the placeholders filled in: clean.
- `caddy validate` (caddy:2 docker image) on the Caddyfile with a sample domain: "Valid configuration".
- coturn (coturn/coturn docker image) starts with `turnserver.conf` and no config errors. Newer coturn logs `no-cli` as deprecated; Ubuntu 24.04's coturn 4.6 still needs it.
- Not tested: a real run of `setup.sh`, the Let's Encrypt certificate, or ufw. Those need the server.
