# guard.py --> who is connecting and whether they get in: client ip, bans, per-ip limits,
# browser/os/country labels for /metrics, ntfy pushes. server.py keeps the signaling.
import asyncio
import hmac
import importlib
import ipaddress
import os
import re
import time
from collections import defaultdict, deque
from pathlib import Path

import aiohttp

LOOPBACK = {"127.0.0.1", "::1"}
REJECT_REASONS = ("banned", "rate_limited", "room_full", "bad_join", "too_big")

# first match wins --> edge/opera also say chrome, chrome says safari, android says linux
BROWSERS = [
    ("Edge", r"Edg(e|A|iOS)?/"),
    ("Opera", r"OPR/|Opera"),
    ("Samsung", r"SamsungBrowser/"),
    ("Firefox", r"Firefox/|FxiOS/"),
    ("Chrome", r"Chrome/|CriOS/"),
    ("Safari", r"Safari/"),
]
SYSTEMS = [
    ("Android", r"Android"),
    ("iOS", r"iPhone|iPad|iPod"),
    ("Windows", r"Windows"),
    ("ChromeOS", r"CrOS"),
    ("macOS", r"Macintosh|Mac OS X"),
    ("Linux", r"Linux"),
]


def parse_ua(ua):
    browser = next((name for name, pattern in BROWSERS if re.search(pattern, ua)), "other")
    system = next((name for name, pattern in SYSTEMS if re.search(pattern, ua)), "other")

    return browser, system


# client_ip --> X-Forwarded-For when the request came from caddy on loopback, else the socket
def client_ip(request):
    remote = request.remote or ""
    forwarded = request.headers.get("X-Forwarded-For", "")
    if remote in LOOPBACK and forwarded:
        # rightmost entry is the one caddy added, anything left of it came from the client
        with_caddy = forwarded.split(",")[-1].strip()
        try:
            return str(ipaddress.ip_address(with_caddy))
        except ValueError:
            pass

    return remote


# geo_reader --> optional local mmdb (GeoLite2 / DB-IP country), None if missing. no online lookups
def geo_reader(path):
    if not path:
        return None
    try:
        maxminddb = importlib.import_module("maxminddb")
        return maxminddb.open_database(path)
    except ImportError:
        print("GEOIP_DB is set but maxminddb isn't installed (pip install maxminddb), no countries")
    except (OSError, ValueError) as err:
        print(f"can't open GEOIP_DB {path}: {err}, no countries")

    return None


def country(reader, ip):
    if reader is None:
        return ""
    try:
        record = reader.get(ip)
    except ValueError:
        return ""
    if not isinstance(record, dict):
        return ""
    # geolite2 / db-ip --> {"country": {"iso_code": "US"}}, ipinfo --> {"country_code": "US"}
    found = record.get("country")
    code = found.get("iso_code") if isinstance(found, dict) else record.get("country_code")

    return str(code or "")[:2]


def parse_net(text):
    return ipaddress.ip_network(str(text).strip(), strict=False)


def parse_bans(text):
    nets = []
    for line in text.splitlines():
        entry = line.split("#")[0].strip()
        if not entry:
            continue
        try:
            nets.append(parse_net(entry))
        except ValueError:
            print(f"ban file: skipping {entry!r}, not an ip or cidr")

    return nets


def in_bans(nets, ip):
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False

    return any(addr in net for net in nets if net.version == addr.version)


class Guard:
    def __init__(
        self,
        ban_file=None,
        admin_token=None,
        geoip_db=None,
        joins_per_min=0,
        ws_per_ip=0,
        ntfy_url=None,
        ntfy_token=None,
        ntfy_timeout=5.0,
    ):
        self.ban_file = Path(ban_file) if ban_file else None
        self.bans = []
        self.ban_stamp = None
        self.admin_token = admin_token or None
        self.geo = geo_reader(geoip_db)
        self.joins_per_min = joins_per_min
        self.ws_per_ip = ws_per_ip
        self.recent_joins = defaultdict(deque)
        self.open_ws = defaultdict(int)
        self.counts = {"joins": 0, "leaves": 0, "kicks": 0, "messages": 0}
        self.rejected = dict.fromkeys(REJECT_REASONS, 0)
        self.up_since = time.time()
        self.ntfy_url = ntfy_url if ntfy_url and ntfy_token else None
        self.ntfy_token = ntfy_token
        self.ntfy_timeout = ntfy_timeout
        self.ntfy_session = None
        self.ntfy_failed = False
        self.tasks = set()
        self.reload_bans()

    # reload_bans --> re-read the ban file when its mtime/size changed, True if the list changed
    def reload_bans(self):
        if self.ban_file is None:
            return False
        try:
            stat = self.ban_file.stat()
            stamp = (stat.st_mtime_ns, stat.st_size)
        except OSError:
            stamp = None
        if stamp == self.ban_stamp:
            return False
        self.ban_stamp = stamp
        old = set(self.bans)
        try:
            self.bans = parse_bans(self.ban_file.read_text()) if stamp else []
        except OSError as err:
            print(f"can't read ban file {self.ban_file}: {err}")
            return False

        return set(self.bans) != old

    def banned(self, ip):
        self.reload_bans()
        return in_bans(self.bans, ip)

    # write_bans --> temp file + rename so a half-written list is never read
    def write_bans(self, lines):
        if self.ban_file is None:
            return False
        tmp = self.ban_file.with_name(self.ban_file.name + ".tmp")
        try:
            self.ban_file.parent.mkdir(parents=True, exist_ok=True)
            tmp.write_text("".join(f"{line}\n" for line in lines))
            os.replace(tmp, self.ban_file)
        except OSError as err:
            print(f"can't write ban file {self.ban_file}: {err}, ban only lasts until restart")
            return False
        self.reload_bans()

        return True

    def ban_lines(self):
        if self.ban_file is None:
            return []
        try:
            return self.ban_file.read_text().splitlines()
        except OSError:
            return []

    def add_ban(self, net, reason=""):
        if net not in self.bans:
            self.bans.append(net)
        lines = self.ban_lines()
        if net in parse_bans("\n".join(lines)):
            return True
        when = time.strftime("%Y-%m-%d %H:%M:%S")
        note = re.sub(r"[\r\n]+", " ", str(reason or ""))[:200]

        return self.write_bans([*lines, f"{net}  # {when} {note}".rstrip()])

    def remove_ban(self, net):
        self.bans = [b for b in self.bans if b != net]
        kept = []
        for line in self.ban_lines():
            entry = line.split("#")[0].strip()
            try:
                if entry and parse_net(entry) == net:
                    continue
            except ValueError:
                pass
            kept.append(line)

        return self.write_bans(kept)

    # refuse --> reason this ip can't open another call socket right now, None if it can
    def refuse(self, ip):
        if self.banned(ip):
            return "banned"
        now = time.monotonic()
        joins = self.recent_joins[ip]
        while joins and now - joins[0] > 60:
            joins.popleft()
        if not joins:
            self.recent_joins.pop(ip, None)
        if self.joins_per_min and len(joins) >= self.joins_per_min:
            return "rate_limited"
        if self.ws_per_ip and self.open_ws[ip] >= self.ws_per_ip:
            return "rate_limited"
        self.recent_joins[ip].append(now)

        return None

    # reject --> the fail2ban line. counted only for the websocket, a 403 on a page just logs
    def reject(self, ip, reason, counted=True):
        if counted and reason in self.rejected:
            self.rejected[reason] += 1
        print(f"rtpscope reject ip={ip} reason={reason}")

    def opened(self, ip):
        self.open_ws[ip] += 1

    def closed(self, ip):
        self.open_ws[ip] -= 1
        if self.open_ws[ip] <= 0:
            self.open_ws.pop(ip, None)

    def token_ok(self, request):
        given = request.headers.get("Authorization", "")
        want = f"Bearer {self.admin_token}"
        return bool(self.admin_token) and hmac.compare_digest(given.encode(), want.encode())

    # notify --> fire-and-forget ntfy push, signaling never waits on it
    def notify(self, title, body):
        if not self.ntfy_url:
            return
        task = asyncio.get_running_loop().create_task(self.push(title, body))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def push(self, title, body):
        if self.ntfy_session is None:
            timeout = aiohttp.ClientTimeout(total=self.ntfy_timeout)
            self.ntfy_session = aiohttp.ClientSession(timeout=timeout)
        url = f"{str(self.ntfy_url).rstrip('/')}/rtpscope"
        try:
            async with self.ntfy_session.post(
                url,
                data=body.encode(),
                params={"title": title, "tags": "telephone_receiver"},
                headers={"Authorization": f"Bearer {self.ntfy_token}"},
            ) as resp:
                if resp.status >= 400:
                    self.ntfy_error(f"http {resp.status}")
        except (aiohttp.ClientError, TimeoutError) as err:
            self.ntfy_error(repr(err))

    def ntfy_error(self, what):
        if not self.ntfy_failed:
            print(f"ntfy push failed ({what}), not saying it again")
            self.ntfy_failed = True

    async def close(self):
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        if self.ntfy_session is not None:
            await self.ntfy_session.close()
