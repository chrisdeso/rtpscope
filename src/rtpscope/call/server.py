import argparse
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

from aiohttp import WSMsgType, web

STATIC = Path(__file__).parent / "static"
MAX_PEERS = 10
TURN_TTL = 12 * 60 * 60

ICE = web.AppKey("ice", dict)
STATS_DIR = web.AppKey("stats_dir", object)
PEER_CAP = web.AppKey("peer_cap", object)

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


async def websocket_handler(request):
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=64 * 1024)
    await ws.prepare(request)
    try:
        join = await ws.receive_json()
    except (TypeError, ValueError):
        await ws.close()
        return ws
    if join.get("type") != "join" or not join.get("room"):
        await ws.send_json({"type": "error", "reason": "first message has to be a join"})
        await ws.close()
        return ws

    room_name = str(join["room"])[:64]
    room = rooms.setdefault(room_name, {})
    cap = request.app[PEER_CAP]
    if cap and len(room) >= cap:
        await ws.send_json({"type": "error", "reason": f"room is full ({cap} max)"})
        await ws.close()
        return ws

    peer = PeerModel(ws, str(join.get("name") or "anon")[:32])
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
        print(f"{peer.name} ({peer.id}) joined {room_name} [{len(room)}/{cap or 'no cap'}]")

        async for message in ws:
            if message.type != WSMsgType.TEXT:
                continue
            try:
                data_dict = json.loads(message.data)
            except ValueError:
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
        room.pop(peer.id, None)
        if not room:
            rooms.pop(room_name, None)
            started.pop(room_name, None)
        await broadcast(room, {"type": "peer-left", "id": peer.id})
        print(f"{peer.name} ({peer.id}) left {room_name}")

    return ws


def create_call_app(stun=None, turn=None, turn_secret=None, stats_dir=None, max_peers=MAX_PEERS):
    app = web.Application()
    app[ICE] = {"stun": stun or [], "turn": turn or [], "turn_secret": turn_secret}
    app[STATS_DIR] = stats_dir
    app[PEER_CAP] = max_peers
    app.router.add_get("/", index)
    app.router.add_get("/health", health)
    app.router.add_get("/rooms", list_rooms)
    app.router.add_get("/ws", websocket_handler)
    app.router.add_static("/static", STATIC)

    return app


def env_list(name):
    return [item.strip() for item in os.environ.get(name, "").split(",") if item.strip()]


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
    )
    web.run_app(app, host=args.host, port=args.port, ssl_context=ssl_context)


if __name__ == "__main__":
    main()
