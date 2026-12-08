# VPS security: fail2ban, bans, updates

What runs on the VPS to keep scanners and abusive clients off the call server, and how to deal with them by hand. `install.sh` sets it all up. `deploy/monitoring/install.sh` runs it, or you can run it on its own:

```sh
sudo IGNORE_IP=<your home ip> bash /opt/rtpscope/deploy/monitoring/security/install.sh
```

`IGNORE_IP` lists addresses fail2ban must never ban. Separate several with spaces. Leave it out on later runs and the previous value is kept. On the first run it is read from a hand-made `/etc/fail2ban/jail.local` if there is one. Loopback and the tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) are always ignored.

| file | installed as |
|---|---|
| `fail2ban/jail.d/rtpscope.local` | `/etc/fail2ban/jail.d/rtpscope.local` (all jails; read last, so it overrides `jail.local`) |
| `fail2ban/filter.d/rtpscope-*.conf` | `/etc/fail2ban/filter.d/` |
| `fail2ban/action.d/rtpscope-nft.conf` | `/etc/fail2ban/action.d/` (the ban action: nftables, every port) |
| `fail2ban/fail2ban.d/rtpscope.local` | `/etc/fail2ban/fail2ban.d/` (keeps 30 days of ban history for recidive) |
| `ban.sh` | `/usr/local/sbin/rtpscope-ban` |
| `apt/20auto-upgrades`, `apt/52rtpscope-unattended-upgrades` | `/etc/apt/apt.conf.d/` |
| `apt/needrestart-rtpscope.conf` | `/etc/needrestart/conf.d/rtpscope.conf` |
| `samples/`, `test.sh` | not installed: sample log lines and the filter test |

## Jails

| jail | reads | counts | bans after | for |
|---|---|---|---|---|
| `sshd` | journal (`ssh.service`) | failed logins, invalid users, preauth disconnects (`mode = aggressive`), ports 22 and 2222 | 4 in 10 min | 1 h |
| `rtpscope-caddy-scan` | `/var/log/caddy/access.log` | 4xx on paths this site never had: `/wp-login.php`, `/.env`, `/.git/`, `*.php`, `/cgi-bin/`, `../` and similar | 3 in 10 min | 1 day |
| `rtpscope-caddy-4xx` | same | any 4xx | 40 in 2 min | 1 h |
| `rtpscope-caddy-flood` | same | any request | 1200 in 1 min | 10 min |
| `rtpscope-reject` | journal (`rtpscope-call.service`) | `rtpscope reject ... reason=banned\|bad_join\|too_big` | 5 in 10 min | 1 h |
| `rtpscope-ratelimit` | same | `reason=rate_limited` (join rate and websockets per IP) | 30 in 10 min | 15 min |
| `rtpscope-coturn` | journal (`coturn.service`) | TURN logins refused with 401 | 10 in 10 min | 1 h |
| `rtpscope-manual` | journal (`rtpscope-ban` lines) | bans made with `rtpscope-ban add` | 1 | forever (record only) |
| `recidive` | `/var/log/fail2ban.log` | bans from any other jail | 3 in 1 day | 1 week |

Ban times grow for repeat offenders (`bantime.increment`): 1 h, then 2 h, 4 h and so on, up to 4 weeks.

`room_full` refusals are not counted, because joining a full room is not an attack. The flood and rate-limit thresholds are high on purpose: a classroom behind one campus NAT shares one IP, and every open lobby polls `/rooms` every 3 seconds.

### Why nftables and not ufw for fail2ban

fail2ban bans go into its own nftables table (`inet f2b-table`, one set per jail). That table is hooked at input priority -1, ahead of ufw's chains, and it matches every protocol and port. A banned address loses TCP 443, UDP 3478 and the relay ports 49160-49260 alike, and an open websocket or a running TURN relay from it stops at once. ufw would let those established flows continue.

ufw was tried first (`banaction = ufw`) and dropped. ufw merges identical rules, so when two jails ban the same IP they share a single `ufw` rule. When the shorter ban expires, its unban deletes that rule and the longer ban is gone too. Manual bans from `rtpscope-ban` still use ufw `deny` rules. Those persist across reboots on their own and show up in `ufw status`.

Tailscale does not interfere. Tailnet traffic arrives on `tailscale0` from `100.64.0.0/10`, which is in `ignoreip` and refused by `rtpscope-ban`, so nothing on the tailnet can be banned. A drop in any nftables base chain is final, so Tailscale's own accept rules can't let a banned public IP back in.

### The coturn jail needs `verbose`

coturn 4.6 (Ubuntu 24.04 and 26.04) logs the 401 line with a session id but no client address. The address only appears when the session closes (`closed (2nd stage) ... remote <ip>:<port>`, about 60 s later for UDP). The filter joins the two lines by session id. Without `verbose` in `/etc/turnserver.conf`, coturn logs neither line and the jail never fires. `install.sh` warns when `verbose` is missing.

A 401 with an empty user (`user <>`) is the normal first step of every TURN login and is ignored. UDP source addresses can be spoofed, so someone could make coturn log failures for an address they don't own. The threshold of 10 is set with that in mind.

## Who is attacking

```sh
sudo fail2ban-client status                      # jails
sudo fail2ban-client status rtpscope-caddy-scan  # one jail: failures now, total bans, banned ips
sudo rtpscope-ban list                           # ban file, ufw manual bans, fail2ban bans per jail
sudo nft list table inet f2b-table               # what fail2ban is dropping right now

# most banned addresses, all jails
sudo grep ' Ban ' /var/log/fail2ban.log | awk '{print $NF}' | sort | uniq -c | sort -rn | head

# app refusals and kicks, last hour
journalctl -u rtpscope-call --since -1h -g 'rtpscope (reject|kick|ban|unban)'
# turn login failures (needs coturn verbose)
journalctl -u coturn --since -1h -g 'error 401|closed \(2nd stage\)'
# ssh
journalctl -u ssh --since today -g 'Invalid user|Failed|maximum authentication'
# manual bans, who made them
journalctl -t rtpscope-ban
```

The Caddy access log is one JSON object per line. These need `jq` (installed by `install.sh`):

```sh
LOG=/var/log/caddy/access.log
# busiest client ips in the last 20k requests
sudo tail -n 20000 $LOG | jq -r .request.remote_ip | sort | uniq -c | sort -rn | head
# 4xx by ip, status and path
sudo tail -n 20000 $LOG | jq -r 'select(.status >= 400 and .status < 500)
  | "\(.request.remote_ip) \(.status) \(.request.uri)"' | sort | uniq -c | sort -rn | head -20
# everything one address did, with time and user agent
sudo jq -r --arg ip 203.0.113.7 'select(.request.remote_ip == $ip)
  | "\(.ts | todate) \(.request.method) \(.request.uri) \(.status) \(.request.headers["User-Agent"][0] // "-")"' $LOG
# requests per minute (spot a flood)
sudo tail -n 50000 $LOG | jq -r '.ts / 60 | floor * 60 | todate' | uniq -c | tail -15
# user agents of the scanners
sudo jq -r 'select(.status == 404) | .request.headers["User-Agent"][0] // "-"' $LOG | sort | uniq -c | sort -rn | head
```

Caddy rotates the file itself (`access-*.log` next to it). To search older traffic, run the same `jq` over `/var/log/caddy/access-*.log`.

Who is in a call right now (room, peer id, name, IP, browser, OS, country, join time):

```sh
sudo rtpscope-ban peers
```

The same people show up in Grafana as `rtpscope_peer_info`.

## Ban, unban, kick

```sh
sudo rtpscope-ban add 203.0.113.7 joined as "admin" and spammed the lobby
sudo rtpscope-ban add 198.51.100.0/24 whole range keeps coming back
sudo rtpscope-ban del 203.0.113.7       # undoes add, and lifts any fail2ban ban on that address
sudo rtpscope-ban kick 3f9a             # peer id from `peers`: out of the call, can rejoin
sudo rtpscope-ban kick 203.0.113.7      # everyone from that address
```

`add` refuses loopback, the tailnet and anything in fail2ban's `ignoreip`, so you can't lock yourself out by mistake. It also sends a push to the ntfy topic `rtpscope` when `NTFY_URL` and `NTFY_TOKEN` are set in `/etc/rtpscope/call.env`.

### What a ban does

`rtpscope-ban add <ip>` makes three changes:

1. **App ban file.** It calls `POST /admin/ban` on `127.0.0.1:9180` with `ADMIN_TOKEN` from `/etc/rtpscope/call.env`. The app writes `BAN_FILE` (default `/var/lib/rtpscope/banned.txt`), kicks anyone from that address right away, answers their HTTP requests with 403 and refuses their websocket joins. If the app is down, `rtpscope-ban` appends the line to the file itself, and the app reads it within 5 s of coming back.
2. **ufw.** It adds a `deny from <ip>` rule above every allow rule, covering all ports, TCP and UDP. It also closes open sockets (`ss -K`) and clears conntrack entries, so a live websocket or TURN relay stops too. ufw rules survive reboots.
3. **fail2ban record.** It logs `rtpscope-ban add ip=...` to the journal. The `rtpscope-manual` jail picks that up and records the ban, so it appears in `fail2ban-client status`, in the fail2ban exporter and in Grafana, and counts toward `recidive`. This jail has no firewall action of its own.

Automatic bans go the other way. A jail matches log lines and adds the address to its nftables set until the ban time runs out. The app is not told. A banned client can't reach Caddy or coturn anyway, and it gets kicked when its websocket drops. Clients the app refuses with `reason=banned` and keep retrying end up in the `rtpscope-reject` jail and get dropped at the firewall as well.

`rtpscope-ban del` reverses all three steps and also runs `fail2ban-client unban <ip>`, which lifts that address from every jail.

## Incident checklist

1. **What is happening.** Look at the Grafana "rtpscope VPS" dashboard: request rate, 4xx, websocket rejects, peers. Run `sudo rtpscope-ban peers` and the Caddy one-liners above.
2. **Is it one address or many.** For one address or a small range, use `rtpscope-ban add <ip|cidr> <reason>`. For many addresses (a botnet or a crawler farm), raise the jail thresholds instead. Don't ban ranges you can't name, because a campus NAT or a phone carrier range can take out real users.
3. **Someone unwanted in a call.** Run `rtpscope-ban kick <peer>`. If they rejoin, run `rtpscope-ban add <ip>`. Rooms have no passwords, and the lobby lists every active room, so a new room name won't keep them out for long.
4. **TURN abuse** (relay traffic with nobody in a call, or many 401s). Check `journalctl -u coturn -g 'closed \(2nd stage\)'` for the addresses. If `TURN_SECRET` may have leaked, re-run `deploy/hetzner/setup.sh` after deleting the `TURN_SECRET=` line from `/etc/rtpscope/call.env`. That makes a new secret, and every login minted with the old one stops working within its 12 h expiry.
5. **The admin token leaked.** Delete `ADMIN_TOKEN=` from `/etc/rtpscope/call.env`, re-run `deploy/monitoring/install.sh` (it generates a new one) and check `journalctl -u rtpscope-call -g 'rtpscope (ban|unban|kick)'` for changes you didn't make. The admin API is only reachable on the tailnet and from the box itself.
6. **You locked yourself out.** Connect over the tailnet (`ssh` to the Tailscale name; tailnet addresses are never banned) or use the Hetzner web console. Then run `sudo rtpscope-ban del <your ip>`, and add your IP to `IGNORE_IP` on the next `install.sh` run.
7. **Afterwards.** Keep the evidence (`journalctl ... > file`, copies of `access-*.log`), note what you banned and why (the reason is saved in the ban file and the ufw comment), and lift range bans once they're no longer needed.

## SSH hardening (suggestions, not applied)

`install.sh` does not change the SSH config. With SSH on 2222 behind fail2ban, these would be the next steps, in `/etc/ssh/sshd_config.d/50-rtpscope.conf`:

```
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
MaxAuthTries 3
LoginGraceTime 20
AllowUsers root
```

- Test with `sshd -t` and keep one session open while you reconnect in a second one.
- Once the tailnet path works, close 22 and 2222 to the internet (`ufw delete allow 22/tcp`, the same for 2222) and SSH only over Tailscale. The Hetzner web console is the fallback.
- `PermitRootLogin prohibit-password` still lets root in with a key. A normal user with sudo plus `PermitRootLogin no` is stricter, but `deploy.sh` would then need passwordless sudo.

## Updates

`unattended-upgrades` installs security updates only (`-security` pockets plus Ubuntu Pro ESM if enabled), every day after `apt-daily` refreshes the package lists. It never reboots by itself. When a kernel or libc update needs a reboot, `rtpscope_reboot_required` turns 1 (`scan/`, hourly). Reboot at a quiet time. All services come back on their own.

`needrestart` normally restarts services whose libraries were updated. It is told to skip `rtpscope-call` and `coturn`, because restarting either one drops every live call. Restart them yourself when nobody is in a call. `sudo needrestart -r l` lists what still runs old libraries.

Pending updates: `rtpscope_apt_upgradable{kind="security"|"all"}`. Known vulnerabilities in the call server's Python packages: `rtpscope_vuln_findings{scanner,severity}` (pip-audit and osv-scanner, daily). See `deploy/monitoring/scan/`.

## Testing the filters

```sh
deploy/monitoring/security/test.sh
```

This runs Ubuntu 26.04's fail2ban in a throwaway container on the lines in `samples/`. Every jail's `maxretry` is set to 1, and the test checks exactly which addresses each jail bans. The samples include lines that must not match: a normal visitor, `room_full`, a successful TURN login, and JSON log lines with fake `remote_ip`/`status` keys planted in headers and URLs. The coturn lines are real coturn 4.6.1 output.
