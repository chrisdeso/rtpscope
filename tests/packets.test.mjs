import assert from "node:assert/strict";
import { test } from "node:test";

import { curve, packetRates, spawnCount, travelMs } from "../src/rtpscope/call/static/packets.js";

test("packetRates turns cumulative counters into per-second rates", () => {
  const prev = { t: 0, videoSent: 100, retxSent: 0, audioSent: 50, videoPackets: 200, audioPackets: 40, videoLost: 1 };
  const row = {
    t: 2000,
    videoSent: 360,
    retxSent: 10,
    audioSent: 150,
    videoPackets: 440,
    audioPackets: 140,
    videoLost: 9,
  };
  assert.deepEqual(packetRates(prev, row), {
    outVideo: 125,
    outAudio: 50,
    retx: 5,
    inVideo: 120,
    inAudio: 50,
    lost: 4,
  });
});

test("packetRates needs two samples and ignores counters that went backwards", () => {
  assert.equal(packetRates(null, { t: 1000 }), null);
  assert.equal(packetRates({ t: 1000 }, { t: 1000 }), null);
  const r = packetRates({ t: 0, videoLost: 5, videoSent: 10 }, { t: 1000, videoLost: 3, videoSent: null });
  assert.equal(r.lost, 0);
  assert.equal(r.outVideo, 0);
});

test("spawnCount carries the remainder so low rates still show up", () => {
  let budget = 0;
  let total = 0;
  for (let i = 0; i < 60; i++) {
    const out = spawnCount(budget, 2, 4, 1 / 60);
    budget = out.budget;
    total += out.count;
  }
  assert.equal(total, 0);
  assert.ok(Math.abs(budget - 0.5) < 1e-9);
  const busy = spawnCount(0, 125, 4, 1);
  assert.equal(busy.count, 31);
  assert.equal(spawnCount(0, 125, 4, 1, 3).count, 10);
});

test("travelMs grows with rtt, wobbles with jitter and stays in bounds", () => {
  assert.equal(travelMs(0, 0, () => 0.5), 900);
  assert.equal(travelMs(100, 0, () => 0.5), 1100);
  assert.equal(travelMs(100, 50, () => 1), 1400);
  assert.equal(travelMs(100, 50, () => 0), 800);
  assert.equal(travelMs(5000, 0), 3200);
});

test("curve starts and ends on the tiles and bows to one side", () => {
  const a = { x: 0, y: 0 };
  const b = { x: 100, y: 0 };
  assert.deepEqual(curve(a, b, 40, 0), a);
  assert.deepEqual(curve(a, b, 40, 1), b);
  assert.deepEqual(curve(a, b, 40, 0.5), { x: 50, y: 20 });
  assert.equal(curve(a, b, -40, 0.5).y, -20);
});
