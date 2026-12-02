import asyncio
import base64
import hashlib
import hmac
import time

from aiohttp.test_utils import TestClient, TestServer

from rtpscope.call import server
from rtpscope.call.server import create_call_app


def run(test, app=None):
    async def main():
        async with TestClient(TestServer(app or create_call_app())) as client:
            await test(client)

    asyncio.run(main())


async def join(client, room="lab", name="a"):
    ws = await client.ws_connect("/ws")
    await ws.send_json({"type": "join", "room": room, "name": name})

    return ws, await ws.receive_json(timeout=2)


def test_pages_served():
    async def test(client):
        assert (await client.get("/health")).status == 200
        assert "rtpscope" in await (await client.get("/")).text()
        assert (await client.get("/static/call.js")).status == 200

    run(test)


def test_join_relay_leave():
    async def test(client):
        a, welcome_a = await join(client, name="alice")
        assert welcome_a["type"] == "welcome"
        assert welcome_a["peers"] == []

        b, welcome_b = await join(client, name="bob")
        assert welcome_b["peers"] == [{"id": welcome_a["id"], "name": "alice"}]
        joined = await a.receive_json(timeout=2)
        assert joined == {"type": "peer-joined", "id": welcome_b["id"], "name": "bob"}

        offer = {"sdp": {"type": "offer", "sdp": "v=0"}}
        await b.send_json({"type": "signal", "to": welcome_a["id"], "data": offer})
        relayed = await a.receive_json(timeout=2)
        assert relayed == {"type": "signal", "from": welcome_b["id"], "data": offer}

        await b.close()
        assert await a.receive_json(timeout=2) == {"type": "peer-left", "id": welcome_b["id"]}
        await a.close()

    run(test)
    assert server.rooms == {}


def test_rooms_are_separate():
    async def test(client):
        a, _ = await join(client, room="one")
        b, welcome_b = await join(client, room="two")
        assert welcome_b["peers"] == []
        await a.close()
        await b.close()

    run(test)


def test_room_full_with_cap():
    async def test(client):
        sockets = [(await join(client, name=str(i)))[0] for i in range(3)]
        _, reply = await join(client, name="late")
        assert reply["type"] == "error"
        for ws in sockets:
            await ws.close()

    run(test, create_call_app(max_peers=3))


def test_default_cap_is_ten():
    async def test(client):
        sockets = [(await join(client, name=str(i)))[0] for i in range(10)]
        _, reply = await join(client, name="late")
        assert reply["type"] == "error"
        for ws in sockets:
            await ws.close()

    run(test)


def test_cap_zero_means_no_cap():
    async def test(client):
        sockets = []
        for i in range(12):
            ws, reply = await join(client, name=str(i))
            assert reply["type"] == "welcome"
            sockets.append(ws)
        listed = await (await client.get("/rooms")).json()
        assert len(listed[0]["peers"]) == 12
        for ws in sockets:
            await ws.close()

    run(test, create_call_app(max_peers=0))


def test_first_message_must_be_join():
    async def test(client):
        ws = await client.ws_connect("/ws")
        await ws.send_json({"type": "signal"})
        assert (await ws.receive_json(timeout=2))["type"] == "error"

    run(test)


def test_active_rooms_listed():
    async def test(client):
        assert await (await client.get("/rooms")).json() == []
        a, _ = await join(client, room="lab", name="alice")
        b, _ = await join(client, room="lab", name="bob")
        c, _ = await join(client, room="other", name="carol")

        listed = await (await client.get("/rooms")).json()
        assert [r["room"] for r in listed] == ["lab", "other"]
        assert listed[0]["peers"] == ["alice", "bob"]
        assert listed[0]["max"] == 10
        assert listed[0]["started"] <= time.time()

        for ws in (a, b, c):
            await ws.close()
        await asyncio.sleep(0.05)
        assert await (await client.get("/rooms")).json() == []

    run(test)
    assert server.started == {}


def test_no_ice_servers_by_default():
    async def test(client):
        a, welcome = await join(client)
        assert welcome["iceServers"] == []
        await a.close()

    run(test)


def test_turn_credentials():
    async def test(client):
        a, welcome = await join(client)
        stun, turn = welcome["iceServers"]
        assert stun == {"urls": "stun:192.0.2.1:3478"}
        assert turn["urls"] == ["turn:192.0.2.1:3478"]

        expiry, peer_id = turn["username"].split(":")
        assert peer_id == welcome["id"]
        assert int(expiry) > time.time()
        digest = hmac.new(b"s3cret", turn["username"].encode(), hashlib.sha1).digest()
        assert turn["credential"] == base64.b64encode(digest).decode()
        await a.close()

    app = create_call_app(
        stun=["stun:192.0.2.1:3478"], turn=["turn:192.0.2.1:3478"], turn_secret="s3cret"
    )
    run(test, app)
