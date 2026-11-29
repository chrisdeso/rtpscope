# H1: browsers send {type: "stats"} once a second --> server appends to <stats_dir>/<room>.csv
import asyncio
import csv

from aiohttp.test_utils import TestClient, TestServer

from rtpscope.call.server import create_call_app


async def join(client, room, name):
    ws = await client.ws_connect("/ws")
    await ws.send_json({"type": "join", "room": room, "name": name})
    return ws, await ws.receive_json(timeout=2)


def run(app, test):
    async def main():
        async with TestClient(TestServer(app)) as client:
            await test(client)

    asyncio.run(main())


def test_stats_rows_land_in_room_csv(tmp_path):
    async def test(client):
        a, _ = await join(client, "lab/1", "alice")
        b, wb = await join(client, "lab/1", "bob")
        await a.receive_json(timeout=2)  # peer-joined
        row = {"strategy": "S2", "rung": 1, "rungName": "480p", "reason": "bandwidth low"}
        row["psnr"] = 41.2
        await a.send_json({"type": "stats", "peer": wb["id"], "row": row})
        await a.send_json({"type": "stats", "peer": wb["id"], "row": {**row, "rung": 2}})
        await asyncio.sleep(0.2)
        await a.close()
        await b.close()

    run(create_call_app(stats_dir=tmp_path), test)
    # room name is made safe for a filename
    rows = list(csv.DictReader((tmp_path / "lab_1.csv").open()))
    assert [r["rung"] for r in rows] == ["1", "2"]
    assert rows[0]["from"] == "alice" and rows[0]["to"] == "bob"
    assert rows[0]["reason"] == "bandwidth low" and rows[0]["psnr"] == "41.2"


def test_stats_ignored_without_stats_dir(tmp_path):
    async def test(client):
        a, _ = await join(client, "lab", "alice")
        await a.send_json({"type": "stats", "peer": "x", "row": {"rung": 0}})
        await a.send_json({"type": "signal", "to": "nobody", "data": {}})
        await a.close()

    run(create_call_app(), test)
    assert not list(tmp_path.iterdir())
