// adapt.test.mjs --> H1 decide() on made-up traces, plus readStats() and psnr(). run: node --test tests/
import assert from "node:assert/strict";
import { test } from "node:test";

import { LADDER, TUNING, decide, initialState, readStats } from "../src/rtpscope/call/static/adapt.js";
import { psnr } from "../src/rtpscope/call/static/quality.js";

// feed a list of stats ticks through decide(), return the rung after each tick
function run(trace, strategy = "S2") {
  let state = initialState();
  return trace.map((stats) => {
    const d = decide(state, stats, strategy);
    state = d.state;
    return d.rung;
  });
}
const tick = (estimateKbps, extra = {}) => ({ estimate: estimateKbps * 1000, loss: 0, rttMs: 20, ...extra });
const repeat = (n, make) => Array.from({ length: n }, make);

test("trace 1, bandwidth collapse: steps down one rung per bad tick, stops at the bottom", () => {
  const trace = [...repeat(3, () => tick(2000)), ...repeat(4, () => tick(250))];
  assert.deepEqual(run(trace), [0, 0, 0, 1, 2, 2, 2]);
});

test("trace 2, recovery: climbs one rung only after upTicks good ticks in a row", () => {
  const trace = [...repeat(2, () => tick(250)), ...repeat(12, () => tick(2000))];
  const rungs = run(trace);
  assert.deepEqual(rungs.slice(0, 2), [1, 2]);
  // 5 good ticks to reach 480p, 5 more to reach 720p
  assert.equal(rungs[2 + TUNING.upTicks - 2], 2);
  assert.equal(rungs[2 + TUNING.upTicks - 1], 1);
  assert.equal(rungs[2 + 2 * TUNING.upTicks - 1], 0);
});

test("trace 3, flapping estimate: one bad tick resets the climb (no flapping up and down)", () => {
  // at 480p a dip to 500 kb/s (< 0.9 * 600) is a bad tick; one every 4th tick keeps it from climbing
  const trace = [tick(250), ...repeat(12, (_, i) => (i % 4 === 3 ? tick(500) : tick(2000)))];
  const rungs = run(trace);
  assert.ok(rungs.every((r) => r >= 1), `never reached 720p: ${rungs}`);
});

test("trace 4, RTT ramp with plenty of bandwidth: S3 steps down, S2 does not", () => {
  const trace = [20, 20, 25, 40, 70, 100, 130, 160].map((rtt) => tick(3000, { rttMs: rtt }));
  assert.deepEqual(run(trace, "S2"), [0, 0, 0, 0, 0, 0, 0, 0]);
  const s3 = run(trace, "S3");
  assert.equal(s3[3], 0); // 40 ms is within rttRiseMs of the 20 ms baseline
  assert.equal(s3[5], 1); // 100 ms = 80 above baseline --> delay rising
  assert.equal(s3.at(-1), 2);
});

test("trace 5, link between two rungs: a failed climb doubles the wait (no flapping)", () => {
  // 1.0 Mb/s can carry 480p (0.6) but not 720p (1.2 * 0.9 = 1.08)
  const rungs = run(repeat(60, () => tick(1000)));
  const climbs = rungs.filter((r, i) => i > 0 && r < rungs[i - 1]).length;
  // climbs after 5, then 10, then 20 good ticks --> 3 tries in a minute instead of 10
  assert.equal(climbs, 3);
  assert.equal(rungs.at(-1), 1);
});

test("packet loss alone steps down", () => {
  assert.deepEqual(run([tick(3000, { loss: 0.1 }), tick(3000, { loss: 0.1 })]), [1, 2]);
});

test("S0 stays at 720p and S1 never picks a rung", () => {
  const trace = repeat(5, () => tick(100, { loss: 0.3 }));
  assert.deepEqual(run(trace, "S0"), [0, 0, 0, 0, 0]);
  assert.deepEqual(run(trace, "S1"), [null, null, null, null, null]);
});

test("decide() does not mutate the state it was given", () => {
  const state = Object.freeze(initialState());
  decide(state, tick(100), "S2");
  assert.deepEqual(state, initialState());
});

test("readStats: bitrate from byte deltas, latency = rtt/2 + jitter buffer", () => {
  const report = (t, bytes, jbDelay, jbCount) => [
    { id: "o", type: "outbound-rtp", kind: "video", timestamp: t, bytesSent: bytes, framesPerSecond: 30, frameHeight: 720 },
    { id: "i", type: "inbound-rtp", kind: "video", timestamp: t, bytesReceived: bytes, jitterBufferDelay: jbDelay, jitterBufferEmittedCount: jbCount },
    { id: "tr", type: "transport", selectedCandidatePairId: "cp" },
    { id: "cp", type: "candidate-pair", availableOutgoingBitrate: 1_500_000, currentRoundTripTime: 0.04 },
  ];
  const first = readStats(report(1000, 0, 0, 0));
  assert.equal(first.sendBitrate, null);
  const second = readStats(report(2000, 125_000, 1.5, 30), first);
  assert.equal(second.sendBitrate, 1_000_000); // 125 kB in 1 s = 1 Mb/s
  assert.equal(second.jitterBufferMs, 50); // 1.5 s over 30 frames
  assert.equal(second.latencyMs, 70); // 40/2 + 50
  assert.equal(second.estimate, 1_500_000);
});

test("psnr: identical = Infinity, known error = known dB", () => {
  const a = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  assert.equal(psnr(a, a), Infinity);
  const b = a.map((v, i) => (i % 4 === 3 ? v : v + 5)); // every channel off by 5 --> MSE 25
  assert.ok(Math.abs(psnr(a, b) - 10 * Math.log10((255 * 255) / 25)) < 1e-9);
});

test("ladder is ordered best to worst", () => {
  for (let i = 1; i < LADDER.length; i++) assert.ok(LADDER[i].maxBitrate < LADDER[i - 1].maxBitrate);
});

test("readStats: received audio loss / concealment per tick, a/v offset from playout timestamps", () => {
  const report = (t, lost, got, concealed, samples, videoPlayout, audioPlayout) => [
    { id: "iv", type: "inbound-rtp", kind: "video", timestamp: t, estimatedPlayoutTimestamp: videoPlayout },
    {
      id: "ia", type: "inbound-rtp", kind: "audio", timestamp: t, jitter: 0.004, packetsLost: lost,
      packetsReceived: got, concealedSamples: concealed, totalSamplesReceived: samples,
      estimatedPlayoutTimestamp: audioPlayout,
    },
  ];
  const first = readStats(report(1000, 0, 0, 0, 0, 5000, 5000));
  assert.equal(first.audioLossPct, null);
  // 5 of 50 packets lost, 4800 of 48000 samples concealed, video shows a capture 40 ms older
  const second = readStats(report(2000, 5, 45, 4800, 48000, 5960, 6000), first);
  assert.equal(second.audioLossPct, 10);
  assert.equal(second.audioConcealedPct, 10);
  assert.equal(second.audioJitterMs, 4);
  assert.equal(second.avSyncMs, 40); // + = video behind audio
});
