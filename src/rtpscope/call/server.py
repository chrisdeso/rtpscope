import argparse
import asyncio
import base64
import csv
import hashlib
import hmac
import json
import os
import re
import ssl
import time
import uuid
from contextlib import suppress
from pathlib import Path

from aiohttp import WebSocketError, WSCloseCode, WSMsgType, web

from rtpscope.call.guard import Guard, client_ip, country, in_bans, parse_net, parse_ua

STATIC = Path(__file__).parent / "static"
MAX_PEERS = 10
TURN_TTL = 12 * 60 * 60

ICE = web.AppKey("ice", dict)
STATS_DIR = web.AppKey("stats_dir", object)
PEER_CAP = web.AppKey("peer_cap", object)
GUARD = web.AppKey("guard", Guard)
BAN_FILE = "/var/lib/rtpscope/banned.txt"
JOINS_PER_MIN = 20
WS_PER_IP = 10

# what the browser shows for each refusal (banned stays the bare word, as in the contract)
REFUSED_TEXT = {
    "banned": "banned",
    "rate_limited": "too many joins from your network, wait a minute and try again",
}

STATS_FIELDS = [
    "wall", "room", "from", "to", "strategy", "t", "rung", "rungName", "reason",
    "sendBitrate", "sendFps", "sendHeight", "limitation", "estimate", "rttMs", "loss",
    "recvBitrate", "recvFps", "recvHeight", "framesDropped", "freezeCount",
    "jitterMs", "jitterBufferMs", "latencyMs", "psnr",
    "audioJitterMs", "audioLossPct", "audioConcealedPct", "avSyncMs",
    "recvLossPct", "dropped", "freezes", "decodeFps", "localType", "remoteType",
]  # fmt: skip


class PeerModel:
    def __init__(self, ws, name):
        self.id = uuid.uuid4().hex[:4]
        self.ws = ws
        self.name = name
        self.ip = ""
        self.ua = ""
        self.browser = ""
        self.os = ""
        self.country = ""
        self.joined_at = time.time()


rooms = {}
started = {}


async def index(request):
    return web.FileResponse(STATIC / "index.html")


async def list_rooms(request):
    active = [
        {
            "room": name,
            "peers": [p.name for p in room.values()],
            "max": request.app[PEER_CAP] or None,
            "started": started.get(name),
        }
        for name, room in rooms.items()
        if room
    ]
    active.sort(key=lambda r: r["started"] or 0)

    return web.json_response(active)


async def health(request):
    return web.Response(text="This message indicates the server is up")


def all_peers():
    return [(room_name, p) for room_name, room in rooms.items() for p in room.values()]


def label(value):
    return str(value).replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


# metrics --> prometheus text format by hand, no client library. peer_info is one series per person
async def metrics(request):
    guard = request.app[GUARD]
    guard.reload_bans()
    everyone = all_peers()
    lines = [
        "# HELP rtpscope_rooms rooms with at least one person in them",
        "# TYPE rtpscope_rooms gauge",
        f"rtpscope_rooms {sum(1 for room in rooms.values() if room)}",
        "# HELP rtpscope_peers people connected right now",
        "# TYPE rtpscope_peers gauge",
        f"rtpscope_peers {len(everyone)}",
        "# HELP rtpscope_peer_info one series per connected person, value is always 1",
        "# TYPE rtpscope_peer_info gauge",
    ]
    for room_name, p in everyone:
        labels = {
            "room": room_name,
            "peer": p.id,
            "name": p.name,
            "ip": p.ip,
            "browser": p.browser,
            "os": p.os,
            "country": p.country,
        }
        pairs = ",".join(f'{k}="{label(v)}"' for k, v in labels.items())
        lines.append(f"rtpscope_peer_info{{{pairs}}} 1")
    lines += [
        "# HELP rtpscope_joins_total people who got into a room",
        "# TYPE rtpscope_joins_total counter",
        f"rtpscope_joins_total {guard.counts['joins']}",
        "# HELP rtpscope_leaves_total people who left a room (kicks included)",
        "# TYPE rtpscope_leaves_total counter",
        f"rtpscope_leaves_total {guard.counts['leaves']}",
        "# HELP rtpscope_ws_rejected_total websocket joins refused, by reason",
        "# TYPE rtpscope_ws_rejected_total counter",
        *(f'rtpscope_ws_rejected_total{{reason="{k}"}} {v}' for k, v in guard.rejected.items()),
        "# HELP rtpscope_kicks_total people removed through the admin api or a ban",
        "# TYPE rtpscope_kicks_total counter",
        f"rtpscope_kicks_total {guard.counts['kicks']}",
        "# HELP rtpscope_banned_entries ips and cidrs in the ban list",
        "# TYPE rtpscope_banned_entries gauge",
        f"rtpscope_banned_entries {len(guard.bans)}",
        "# HELP rtpscope_ws_messages_total websocket messages received from joined peers",
        "# TYPE rtpscope_ws_messages_total counter",
        f"rtpscope_ws_messages_total {guard.counts['messages']}",
        "# HELP rtpscope_up_since_seconds unix time the server started",
        "# TYPE rtpscope_up_since_seconds gauge",
        f"rtpscope_up_since_seconds {guard.up_since:.3f}",
    ]
    body = "\n".join(lines) + "\n"

    return web.Response(body=body.encode(), content_type="text/plain", charset="utf-8")


# kick --> tell matching peers why, then close them. their handler's finally does the peer-left
async def kick(guard, match, reason):
    targets = [p for _, p in all_peers() if match(p)]
    for p in targets:
        print(f"rtpscope kick ip={p.ip} peer={p.id} name={p.name!r} reason={reason}")
        guard.counts["kicks"] += 1
        await send(p, {"type": "error", "reason": reason})
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(p.ws.close(), 2)

    return len(targets)


async def kick_banned(guard):
    return await kick(guard, lambda p: guard.banned(p.ip), "banned")


# ban_gate --> picks up ban file edits, kicks newly banned people, 403s banned ips (not /ws, the
# socket gets a proper error message there instead)
@web.middleware
async def ban_gate(request, handler):
    guard = request.app[GUARD]
    if guard.reload_bans():
        await kick_banned(guard)
    ip = client_ip(request)
    if request.path != "/ws" and guard.banned(ip):
        guard.reject(ip, "banned", counted=False)
        raise web.HTTPForbidden(text="banned")

    return await handler(request)


async def watch_bans(app):
    guard = app[GUARD]

    async def loop():
        while True:
            await asyncio.sleep(5)
            if guard.reload_bans():
                await kick_banned(guard)

    task = asyncio.create_task(loop())
    yield
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task
    await guard.close()


def admin_only(handler):
    async def checked(request):
        if not request.app[GUARD].token_ok(request):
            raise web.HTTPUnauthorized(text="bad or missing admin token")
        return await handler(request)

    return checked


async def body_json(request):
    try:
        data = await request.json()
    except ValueError:
        raise web.HTTPBadRequest(text="body has to be json") from None
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text="body has to be a json object")

    return data


def net_from(data):
    target = data.get("ip") or data.get("cidr")
    if not target:
        raise web.HTTPBadRequest(text="need ip or cidr")
    try:
        return parse_net(target)
    except ValueError:
        raise web.HTTPBadRequest(text=f"not an ip or cidr: {target}") from None


@admin_only
async def admin_peers(request):
    listed = [
        {
            "room": room_name,
            "peer": p.id,
            "name": p.name,
            "ip": p.ip,
            "ua": p.ua,
            "browser": p.browser,
            "os": p.os,
            "country": p.country,
            "joined_at": p.joined_at,
        }
        for room_name, p in all_peers()
    ]

    return web.json_response(listed)


# admin_kick --> {peer} (optionally + room) or {ip} (an ip or cidr)
@admin_only
async def admin_kick(request):
    guard = request.app[GUARD]
    data = await body_json(request)
    if data.get("peer"):
        wanted, room_name = str(data["peer"]), data.get("room")
        ids = {id(p) for r, p in all_peers() if p.id == wanted and room_name in (None, r)}
        kicked = await kick(guard, lambda p: id(p) in ids, "removed by the host")
    else:
        net = net_from(data)
        kicked = await kick(guard, lambda p: in_bans([net], p.ip), "removed by the host")

    return web.json_response({"kicked": kicked})


@admin_only
async def admin_ban(request):
    guard = request.app[GUARD]
    data = await body_json(request)
    net = net_from(data)
    saved = guard.add_ban(net, data.get("reason"))
    print(f"rtpscope ban {net} reason={data.get('reason') or ''!r} saved={saved}")
    kicked = await kick(guard, lambda p: in_bans([net], p.ip), "banned")

    return web.json_response({"banned": str(net), "saved": saved, "kicked": kicked})


@admin_only
async def admin_unban(request):
    guard = request.app[GUARD]
    net = net_from(await body_json(request))
    saved = guard.remove_ban(net)
    print(f"rtpscope unban {net} saved={saved}")

    return web.json_response({"unbanned": str(net), "saved": saved})


async def refuse(ws, guard, ip, reason, text=None):
    guard.reject(ip, reason)
    if not ws.closed:
        with suppress(ConnectionResetError):
            await ws.send_json(
                {"type": "error", "reason": text or REFUSED_TEXT.get(reason, reason)}
            )
        await ws.close()

    return ws


def too_big(message):
    error = message.data
    return isinstance(error, WebSocketError) and error.code == WSCloseCode.MESSAGE_TOO_BIG


async def send(peer, message):
    with suppress(ConnectionResetError):
        await peer.ws.send_json(message)


async def broadcast(room, message):
    for peer in list(room.values()):
        await send(peer, message)


def ice_servers(ice, peer_id):
    servers = [{"urls": url} for url in ice.get("stun", [])]
    if ice.get("turn") and ice.get("turn_secret"):
        username = f"{int(time.time()) + TURN_TTL}:{peer_id}"
        digest = hmac.new(ice["turn_secret"].encode(), username.encode(), hashlib.sha1).digest()
        password = base64.b64encode(digest).decode()
        servers.append({"urls": ice["turn"], "username": username, "credential": password})

    return servers


def log_stats(stats_dir, room_name, sender, receiver, row):
    path = Path(stats_dir) / f"{re.sub(r'[^A-Za-z0-9_-]', '_', room_name)}.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    new = not path.exists()
    record_dict = {k: row.get(k) for k in STATS_FIELDS if isinstance(row, dict)}
    record_dict.update(
        wall=round(time.time(), 3), room=room_name, **{"from": sender, "to": receiver}
    )
    with path.open("a", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=STATS_FIELDS, extrasaction="ignore")
        if new:
            writer.writeheader()
        writer.writerow(record_dict)


# websocket_handler --> per-ip gate, then the join, then relay until the socket closes
async def websocket_handler(request):
    guard = request.app[GUARD]
    ip = client_ip(request)
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=64 * 1024)
    await ws.prepare(request)
    reason = guard.refuse(ip)
    if reason:
        return await refuse(ws, guard, ip, reason)

    guard.opened(ip)
    try:
        await serve_peer(request, ws, guard, ip)
    finally:
        guard.closed(ip)

    return ws


async def serve_peer(request, ws, guard, ip):
    first = await ws.receive()
    if first.type == WSMsgType.ERROR and too_big(first):
        await refuse(ws, guard, ip, "too_big")
        return
    if first.type not in (WSMsgType.TEXT, WSMsgType.BINARY):
        await ws.close()
        return
    try:
        join = json.loads(first.data)
    except ValueError:
        join = None
    if not isinstance(join, dict) or join.get("type") != "join" or not join.get("room"):
        await refuse(ws, guard, ip, "bad_join", "first message has to be a join")
        return

    room_name = str(join["room"])[:64]
    room = rooms.setdefault(room_name, {})
    cap = request.app[PEER_CAP]
    if cap and len(room) >= cap:
        await refuse(ws, guard, ip, "room_full", f"room is full ({cap} max)")
        return

    peer = PeerModel(ws, str(join.get("name") or "anon")[:32])
    peer.ip = ip
    peer.ua = request.headers.get("User-Agent", "")[:256]
    peer.browser, peer.os = parse_ua(peer.ua)
    peer.country = country(guard.geo, ip)
    while peer.id in room:
        peer.id = uuid.uuid4().hex[:4]

    started.setdefault(room_name, time.time())
    try:
        await ws.send_json(
            {
                "type": "welcome",
                "id": peer.id,
                "peers": [{"id": p.id, "name": p.name} for p in room.values()],
                "iceServers": ice_servers(request.app[ICE], peer.id),
            }
        )
        await broadcast(room, {"type": "peer-joined", "id": peer.id, "name": peer.name})
        room[peer.id] = peer
        guard.counts["joins"] += 1
        print(
            f"{peer.name} ({peer.id}) joined {room_name} [{len(room)}/{cap or 'no cap'}] "
            f"ip={ip} {peer.browser}/{peer.os} {peer.country}".rstrip()
        )
        guard.notify(f"{peer.name} joined {room_name}", describe(peer, len(room)))

        async for message in ws:
            if message.type == WSMsgType.ERROR and too_big(message):
                guard.reject(ip, "too_big")
                continue
            if message.type != WSMsgType.TEXT:
                continue
            guard.counts["messages"] += 1
            try:
                data_dict = json.loads(message.data)
            except ValueError:
                continue
            if not isinstance(data_dict, dict):
                continue
            if data_dict.get("type") == "signal" and data_dict.get("to") in room:
                relay_dict = {"type": "signal", "from": peer.id, "data": data_dict.get("data")}
                await send(room[data_dict["to"]], relay_dict)
            elif data_dict.get("type") == "stats" and request.app[STATS_DIR]:
                other = room.get(data_dict.get("peer"))
                log_stats(
                    request.app[STATS_DIR],
                    room_name,
                    peer.name,
                    other.name if other else data_dict.get("peer"),
                    data_dict.get("row") or {},
                )
    finally:
        if room.pop(peer.id, None) is peer:
            guard.counts["leaves"] += 1
            guard.notify(f"{peer.name} left {room_name}", describe(peer, len(room)))
        if not room:
            rooms.pop(room_name, None)
            started.pop(room_name, None)
        await broadcast(room, {"type": "peer-left", "id": peer.id})
        print(f"{peer.name} ({peer.id}) left {room_name} ip={ip}")


def describe(peer, in_room):
    where = peer.country or "country unknown"
    return f"ip {peer.ip}, {peer.browser} on {peer.os}, {where}\n{in_room} in the call now"


# create_call_app --> limits and bans are off unless passed in, main() turns them on
def create_call_app(
    stun=None,
    turn=None,
    turn_secret=None,
    stats_dir=None,
    max_peers=MAX_PEERS,
    guard=None,
):
    app = web.Application(middlewares=[ban_gate])
    app[ICE] = {"stun": stun or [], "turn": turn or [], "turn_secret": turn_secret}
    app[STATS_DIR] = stats_dir
    app[PEER_CAP] = max_peers
    app[GUARD] = guard or Guard()
    app.cleanup_ctx.append(watch_bans)
    app.router.add_get("/", index)
    app.router.add_get("/health", health)
    app.router.add_get("/rooms", list_rooms)
    app.router.add_get("/metrics", metrics)
    app.router.add_get("/ws", websocket_handler)
    app.router.add_static("/static", STATIC)
    # admin api only exists with a token --> 404 otherwise
    if app[GUARD].admin_token:
        app.router.add_get("/admin/peers", admin_peers)
        app.router.add_post("/admin/kick", admin_kick)
        app.router.add_post("/admin/ban", admin_ban)
        app.router.add_post("/admin/unban", admin_unban)

    return app


def env_list(name):
    return [item.strip() for item in os.environ.get(name, "").split(",") if item.strip()]


def env_int(name, default):
    return int(os.environ.get(name) or default)


def main():
    parser = argparse.ArgumentParser(description="rtpscope call server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8087)
    parser.add_argument("--cert", help="TLS cert (pem)")
    parser.add_argument("--key", help="TLS private key (pem)")
    parser.add_argument("--stun", action="append", default=env_list("STUN_URL"))
    parser.add_argument("--turn", action="append", default=env_list("TURN_URL"))
    parser.add_argument("--stats-dir", help="folder for per-room stats CSVs (off by default)")
    parser.add_argument(
        "--max-peers", type=int, default=MAX_PEERS, help="cap on people per room, 0 for no cap"
    )
    parser.add_argument(
        "--ban-file",
        default=os.environ.get("BAN_FILE") or BAN_FILE,
        help="one ip or cidr per line, # comments, re-read when it changes",
    )
    parser.add_argument(
        "--joins-per-min",
        type=int,
        default=env_int("JOINS_PER_MIN", JOINS_PER_MIN),
        help="websocket joins per ip per minute, 0 for no limit",
    )
    parser.add_argument(
        "--ws-per-ip",
        type=int,
        default=env_int("WS_PER_IP", WS_PER_IP),
        help="open websockets per ip at once, 0 for no limit",
    )
    args = parser.parse_args()
    turn_secret = os.environ.get("TURN_SECRET")
    if args.turn and not turn_secret:
        parser.error("--turn needs TURN_SECRET set in the environment")

    ssl_context = None
    if args.cert:
        ssl_context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ssl_context.load_cert_chain(args.cert, args.key)

    app = create_call_app(
        stun=args.stun,
        turn=args.turn,
        turn_secret=turn_secret,
        stats_dir=args.stats_dir,
        max_peers=args.max_peers,
        # ADMIN_TOKEN / NTFY_TOKEN are env only so they stay out of ps
        guard=Guard(
            ban_file=args.ban_file,
            admin_token=os.environ.get("ADMIN_TOKEN"),
            geoip_db=os.environ.get("GEOIP_DB"),
            joins_per_min=args.joins_per_min,
            ws_per_ip=args.ws_per_ip,
            ntfy_url=os.environ.get("NTFY_URL"),
            ntfy_token=os.environ.get("NTFY_TOKEN"),
        ),
    )
    web.run_app(app, host=args.host, port=args.port, ssl_context=ssl_context)


if __name__ == "__main__":
    main()
