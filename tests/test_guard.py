import asyncio
import time
from unittest import mock

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer, make_mocked_request

from rtpscope.call import server
from rtpscope.call.guard import Guard, client_ip, parse_ua
from rtpscope.call.server import create_call_app

TOKEN = "t0ken"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
CHROME_LINUX = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)


def run(test, app=None):
    async def main():
        async with TestClient(TestServer(app or create_call_app())) as client:
            await test(client)

    asyncio.run(main())
    assert server.rooms == {}


def app_with(**kwargs):
    kwargs.setdefault("admin_token", TOKEN)
    return create_call_app(guard=Guard(**kwargs))


async def join(client, room="lab", name="a", ip="198.51.100.7", ua=CHROME_LINUX):
    headers = {"X-Forwarded-For": ip, "User-Agent": ua}
    ws = await client.ws_connect("/ws", headers=headers)
    await ws.send_json({"type": "join", "room": room, "name": name})

    return ws, await ws.receive_json(timeout=2)


async def closes(ws):
    # error message (if any), then the close
    while True:
        message = await ws.receive(timeout=2)
        if message.type.name in ("CLOSE", "CLOSING", "CLOSED"):
            return True


def test_parse_ua():
    assert parse_ua(CHROME_LINUX) == ("Chrome", "Linux")
    edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36 Edg/131.0"
    assert parse_ua(edge) == ("Edge", "Windows")
    iphone = (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
    )
    assert parse_ua(iphone) == ("Safari", "iOS")
    android = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36"
    assert parse_ua(android) == ("Chrome", "Android")
    firefox = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0"
    assert parse_ua(firefox) == ("Firefox", "macOS")
    assert parse_ua("") == ("other", "other")


def request_from(remote, forwarded=None):
    transport = mock.Mock()
    transport.get_extra_info.return_value = (remote, 40000)
    headers = {"X-Forwarded-For": forwarded} if forwarded else {}
    return make_mocked_request("GET", "/", headers=headers, transport=transport)


def test_forwarded_for_only_trusted_from_loopback():
    assert client_ip(request_from("127.0.0.1", "203.0.113.9")) == "203.0.113.9"
    assert client_ip(request_from("::1", "203.0.113.9")) == "203.0.113.9"
    # rightmost is what caddy appended, the rest came from the client
    assert client_ip(request_from("127.0.0.1", "6.6.6.6, 203.0.113.9")) == "203.0.113.9"
    assert client_ip(request_from("127.0.0.1", "not-an-ip")) == "127.0.0.1"
    assert client_ip(request_from("127.0.0.1")) == "127.0.0.1"
    assert client_ip(request_from("192.0.2.50", "203.0.113.9")) == "192.0.2.50"


def test_metrics_and_peer_info():
    async def test(client):
        a, welcome = await join(client, room="lab", name='al"ice', ip="198.51.100.7")
        text = await (await client.get("/metrics")).text()
        assert "rtpscope_rooms 1" in text
        assert "rtpscope_peers 1" in text
        info = (
            f'rtpscope_peer_info{{room="lab",peer="{welcome["id"]}",name="al\\"ice",'
            'ip="198.51.100.7",browser="Chrome",os="Linux",country=""} 1'
        )
        assert info in text
        assert "rtpscope_joins_total 1" in text
        for reason in ("banned", "rate_limited", "room_full", "bad_join", "too_big"):
            assert f'rtpscope_ws_rejected_total{{reason="{reason}"}} 0' in text
        assert "rtpscope_kicks_total 0" in text
        assert "rtpscope_banned_entries 0" in text
        assert "rtpscope_ws_messages_total 0" in text
        up_since = float(text.split("\nrtpscope_up_since_seconds ")[1].split()[0])
        assert up_since <= time.time()

        await a.send_json({"type": "signal", "to": "nobody", "data": {}})
        await a.close()
        await asyncio.sleep(0.05)
        text = await (await client.get("/metrics")).text()
        assert "rtpscope_peers 0" in text
        assert "rtpscope_peer_info{" not in text
        assert "rtpscope_leaves_total 1" in text
        assert "rtpscope_ws_messages_total 1" in text

    run(test)


def test_admin_404_without_token_401_with_bad_one():
    async def without(client):
        assert (await client.get("/admin/peers")).status == 404
        assert (await client.post("/admin/ban", json={"ip": "192.0.2.1"})).status == 404

    run(without)

    async def bad(client):
        assert (await client.get("/admin/peers")).status == 401
        wrong = {"Authorization": "Bearer nope"}
        assert (await client.get("/admin/peers", headers=wrong)).status == 401
        assert (await client.post("/admin/kick", json={"peer": "x"}, headers=wrong)).status == 401
        assert (await client.get("/admin/peers", headers=AUTH)).status == 200

    run(bad, app_with())


def test_admin_peers_and_kick():
    async def test(client):
        a, welcome_a = await join(client, name="alice", ip="198.51.100.7")
        b, welcome_b = await join(client, name="bob", ip="198.51.100.8")
        await a.receive_json(timeout=2)

        listed = await (await client.get("/admin/peers", headers=AUTH)).json()
        alice = next(p for p in listed if p["name"] == "alice")
        assert alice["ip"] == "198.51.100.7"
        assert alice["ua"] == CHROME_LINUX
        assert (alice["browser"], alice["os"], alice["country"]) == ("Chrome", "Linux", "")
        assert alice["room"] == "lab"
        assert alice["joined_at"] <= time.time()

        reply = await client.post("/admin/kick", json={"peer": welcome_b["id"]}, headers=AUTH)
        assert await reply.json() == {"kicked": 1}
        assert (await b.receive_json(timeout=2))["type"] == "error"
        assert await closes(b)
        assert await a.receive_json(timeout=2) == {"type": "peer-left", "id": welcome_b["id"]}

        reply = await client.post("/admin/kick", json={"ip": "198.51.100.7"}, headers=AUTH)
        assert await reply.json() == {"kicked": 1}
        assert await closes(a)
        text = await (await client.get("/metrics")).text()
        assert "rtpscope_kicks_total 2" in text
        assert welcome_a["id"] not in text

    run(test, app_with())


def test_ban_refuses_and_kicks(tmp_path):
    ban_file = tmp_path / "banned.txt"

    async def test(client):
        a, _ = await join(client, name="mallory", ip="203.0.113.66")
        reply = await client.post(
            "/admin/ban", json={"ip": "203.0.113.66", "reason": "spam"}, headers=AUTH
        )
        assert await reply.json() == {"banned": "203.0.113.66/32", "saved": True, "kicked": 1}
        assert (await a.receive_json(timeout=2)) == {"type": "error", "reason": "banned"}
        assert await closes(a)
        assert "203.0.113.66/32" in ban_file.read_text()
        assert "spam" in ban_file.read_text()

        _, reply = await join(client, ip="203.0.113.66")
        assert reply == {"type": "error", "reason": "banned"}
        banned = {"X-Forwarded-For": "203.0.113.66"}
        assert (await client.get("/health", headers=banned)).status == 403
        assert (await client.get("/health")).status == 200

        text = await (await client.get("/metrics")).text()
        assert "rtpscope_banned_entries 1" in text
        assert 'rtpscope_ws_rejected_total{reason="banned"} 1' in text

        reply = await client.post("/admin/unban", json={"ip": "203.0.113.66"}, headers=AUTH)
        assert (await reply.json())["saved"] is True
        assert "203.0.113.66" not in ban_file.read_text()
        b, reply = await join(client, ip="203.0.113.66")
        assert reply["type"] == "welcome"
        await b.close()

    run(test, app_with(ban_file=ban_file))


def test_cidr_ban(tmp_path):
    async def test(client):
        a, _ = await join(client, ip="203.0.113.5")
        b, _ = await join(client, ip="198.51.100.5")
        await a.receive_json(timeout=2)
        reply = await client.post("/admin/ban", json={"cidr": "203.0.113.0/24"}, headers=AUTH)
        assert (await reply.json())["kicked"] == 1
        assert await closes(a)
        _, reply = await join(client, ip="203.0.113.200")
        assert reply["reason"] == "banned"
        # ipv6 never matches an ipv4 range
        c, reply = await join(client, ip="2001:db8::1")
        assert reply["type"] == "welcome"
        for ws in (b, c):
            await ws.close()

    run(test, app_with(ban_file=tmp_path / "banned.txt"))


def test_ban_file_reload(tmp_path):
    ban_file = tmp_path / "banned.txt"
    ban_file.write_text("# nobody yet\n")

    async def test(client):
        a, _ = await join(client, ip="192.0.2.10")
        b, _ = await join(client, ip="192.0.2.99")
        await a.receive_json(timeout=2)
        # ban.sh appends --> the next request notices and kicks
        ban_file.write_text("# nobody yet\n192.0.2.0/28  # from ban.sh\nnot-an-ip\n")
        assert (await client.get("/health")).status == 200
        assert (await a.receive_json(timeout=2))["reason"] == "banned"
        assert await closes(a)
        _, reply = await join(client, ip="192.0.2.3")
        assert reply["reason"] == "banned"

        ban_file.write_text("")
        c, reply = await join(client, ip="192.0.2.3")
        assert reply["type"] == "welcome"
        for ws in (b, c):
            await ws.close()

    run(test, app_with(ban_file=ban_file))


def test_unwritable_ban_file_still_bans_in_memory(tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("")

    async def test(client):
        reply = await client.post("/admin/ban", json={"ip": "192.0.2.1"}, headers=AUTH)
        assert (await reply.json())["saved"] is False
        _, reply = await join(client, ip="192.0.2.1")
        assert reply["reason"] == "banned"

    run(test, app_with(ban_file=blocker / "banned.txt"))


def test_admin_bad_body():
    async def test(client):
        bad = await client.post("/admin/ban", data="nope", headers=AUTH)
        assert bad.status == 400
        assert (await client.post("/admin/ban", json={"ip": "x"}, headers=AUTH)).status == 400
        assert (await client.post("/admin/kick", json={}, headers=AUTH)).status == 400

    run(test, app_with())


def test_join_rate_limit():
    async def test(client):
        for i in range(3):
            ws, reply = await join(client, name=str(i), ip="198.51.100.1")
            assert reply["type"] == "welcome"
            await ws.close()
        _, reply = await join(client, ip="198.51.100.1")
        assert reply["type"] == "error"
        # other ips are unaffected
        ws, reply = await join(client, ip="198.51.100.2")
        assert reply["type"] == "welcome"
        await ws.close()
        text = await (await client.get("/metrics")).text()
        assert 'rtpscope_ws_rejected_total{reason="rate_limited"} 1' in text

    run(test, app_with(joins_per_min=3))


def test_concurrent_cap(capsys):
    async def test(client):
        sockets = [(await join(client, name=str(i), ip="198.51.100.1"))[0] for i in range(2)]
        _, reply = await join(client, ip="198.51.100.1")
        assert reply["type"] == "error"
        await sockets[0].close()
        await asyncio.sleep(0.05)
        ws, reply = await join(client, ip="198.51.100.1")
        assert reply["type"] == "welcome"
        for s in (*sockets, ws):
            await s.close()

    run(test, app_with(ws_per_ip=2))
    assert "rtpscope reject ip=198.51.100.1 reason=rate_limited" in capsys.readouterr().out


def test_bad_join_and_too_big_counted(capsys):
    async def test(client):
        ws = await client.ws_connect("/ws")
        await ws.send_str("[1, 2]")
        assert (await ws.receive_json(timeout=2))["type"] == "error"

        ws = await client.ws_connect("/ws")
        await ws.send_str("x" * (65 * 1024))
        assert await closes(ws)

        a, _ = await join(client)
        await a.send_str("y" * (65 * 1024))
        assert await closes(a)
        await asyncio.sleep(0.05)

        text = await (await client.get("/metrics")).text()
        assert 'rtpscope_ws_rejected_total{reason="bad_join"} 1' in text
        assert 'rtpscope_ws_rejected_total{reason="too_big"} 2' in text

    run(test)
    out = capsys.readouterr().out
    assert "rtpscope reject ip=127.0.0.1 reason=bad_join" in out
    assert "joined lab [1/10] ip=198.51.100.7 Chrome/Linux" in out
    assert "left lab ip=198.51.100.7" in out


def test_room_full_logged(capsys):
    async def test(client):
        a, _ = await join(client, ip="198.51.100.1")
        _, reply = await join(client, ip="198.51.100.2")
        assert reply["type"] == "error"
        await a.close()

    run(test, create_call_app(max_peers=1))
    assert "rtpscope reject ip=198.51.100.2 reason=room_full" in capsys.readouterr().out


def ntfy_app(handler):
    hook = web.Application()
    hook.router.add_post("/rtpscope", handler)
    return hook


def test_ntfy_push_on_join_and_leave():
    got = []

    async def publish(request):
        got.append((request.query["title"], request.headers["Authorization"], await request.text()))
        return web.Response(text="{}")

    async def main():
        async with TestServer(ntfy_app(publish)) as ntfy:
            app = app_with(ntfy_url=str(ntfy.make_url("")), ntfy_token="ntfy-secret")
            async with TestClient(TestServer(app)) as client:
                a, _ = await join(client, name="alice", room="lab", ip="198.51.100.7")
                await a.close()
                for _ in range(40):
                    if len(got) == 2:
                        break
                    await asyncio.sleep(0.05)

    asyncio.run(main())
    titles = sorted(title for title, _, _ in got)
    assert titles == ["alice joined lab", "alice left lab"]
    assert all(auth == "Bearer ntfy-secret" for _, auth, _ in got)
    joined = next(body for title, _, body in got if "joined" in title)
    assert "198.51.100.7" in joined
    assert "Chrome on Linux" in joined
    assert "1 in the call now" in joined


def test_ntfy_never_blocks_signaling(capsys):
    async def stuck(request):
        await asyncio.sleep(30)
        return web.Response()

    async def main():
        async with TestServer(ntfy_app(stuck)) as ntfy:
            guard = Guard(ntfy_url=str(ntfy.make_url("")), ntfy_token="x", ntfy_timeout=0.3)
            async with TestClient(TestServer(create_call_app(guard=guard))) as client:
                started = time.monotonic()
                a, welcome = await join(client, name="alice")
                b, _ = await join(client, name="bob")
                assert welcome["type"] == "welcome"
                assert (await a.receive_json(timeout=2))["type"] == "peer-joined"
                assert time.monotonic() - started < 0.3
                await asyncio.sleep(0.5)
                for ws in (a, b):
                    await ws.close()

    asyncio.run(main())
    out = capsys.readouterr().out
    assert out.count("ntfy push failed") == 1


def test_ntfy_off_without_token():
    assert Guard(ntfy_url="http://192.0.2.1").ntfy_url is None
