import assert from "node:assert/strict";
import { test } from "node:test";

import { diagnose, grade, hudText, sparkPath, updateBase } from "../src/rtpscope/call/static/hud.js";

test("hud shows rung, reason, receive side, network and a/v numbers", () => {
  const row = {
    strategy: "S2", rungName: "480p", sendBitrate: 512_000, sendFps: 30, reason: "bandwidth low",
    recvHeight: 360, recvFps: 29.6, latencyMs: 81.4, psnr: 33.04,
    loss: 0.021, jitterMs: 6.2, jitterBufferMs: 45, avSyncMs: -14,
  };
  const lines = hudText(row).split("\n");
  assert.equal(lines[0], "S2 send 480p 512 kb/s 30 fps");
  assert.equal(lines[1], "  bandwidth low");
  assert.equal(lines[2], "recv 360p 30 fps  ~81 ms  33.0 dB");
  assert.equal(lines[3], "loss 2.1%  jitter 6 ms  buf 45 ms  a/v -14 ms");
});

test("missing numbers show as '-'", () => {
  const text = hudText({ strategy: "S1", rungName: "browser", reason: "browser decides", sendBitrate: null });
  assert.match(text, /^S1 send browser - kb\/s - fps/);
  assert.match(text, /loss -%  jitter - ms  buf - ms  a\/v - ms$/);
});

const warm = { ticks: 10, fps: 30, height: 720 };
const clean = {
  strategy: "S2", rung: 0, rungName: "720p", reason: "ok", sendBitrate: 1_100_000, recvBitrate: 1_000_000,
  recvFps: 30, recvHeight: 720, recvLossPct: 0, jitterMs: 5, latencyMs: 40, freezes: 0, dropped: 0, loss: 0,
};
const verdict = (extra, base = warm) => diagnose({ ...clean, ...extra }, base);

test("verdict: clean call is healthy, no media yet is waiting", () => {
  const v = verdict({});
  assert.equal(v.kind, "ok");
  assert.equal(v.tone, "ok");
  assert.equal(v.culprit, "720p · 30 fps");
  assert.equal(diagnose({ strategy: "S2" }).kind, "idle");
});

test("verdict: loss above 1% is the wire (analyze.py loss_pct), above 5% is bad (adapt.js lossDown)", () => {
  assert.equal(verdict({ recvLossPct: 1 }).kind, "ok");
  const warn = verdict({ recvLossPct: 2.5 });
  assert.deepEqual([warn.kind, warn.tone, warn.culprit, warn.dir], ["wire", "warn", "loss 2.5%", "in"]);
  assert.equal(verdict({ recvLossPct: 6 }).tone, "bad");
  const frozen = verdict({ recvLossPct: 2, freezes: 1, dropped: 3 });
  assert.deepEqual([frozen.kind, frozen.tone, frozen.culprit], ["wire", "bad", "loss 2.0% + 1 freeze"]);
});

test("verdict: jitter and delay are the wire", () => {
  assert.equal(verdict({ jitterMs: 30 }).kind, "ok");
  assert.deepEqual(pick(verdict({ jitterMs: 45 })), ["wire", "warn", "jitter 45 ms"]);
  assert.deepEqual(pick(verdict({ jitterMs: 80 })), ["wire", "bad", "jitter 80 ms"]);
  assert.deepEqual(pick(verdict({ latencyMs: 320 })), ["wire", "bad", "delay ~320 ms"]);
});

test("verdict: freezes or dropped frames with a clean network are the pixel path", () => {
  assert.deepEqual(pick(verdict({ freezes: 2 })), ["pixel", "bad", "2 freezes"]);
  assert.deepEqual(pick(verdict({ dropped: 3 })), ["pixel", "warn", "dropped 3 frames"]);
  assert.equal(verdict({ dropped: 6 }).tone, "bad");
  assert.deepEqual(pick(verdict({ psnr: 26 })), ["pixel", "bad", "quality 26.0 dB"]);
  assert.equal(verdict({ psnr: 9 }).kind, "ok", "psnr under PSNR_MIN means the remote isn't the test pattern");
  assert.equal(verdict({ psnr: 26, recvHeight: 360 }).kind, "adapt", "low psnr at a lower resolution is adaptation");
});

test("verdict: a network cause wins over the pixel symptom it produces", () => {
  assert.equal(verdict({ jitterMs: 70, freezes: 1 }).kind, "wire");
  assert.equal(verdict({ jitterMs: 70, freezes: 1 }).found.some((f) => f.kind === "pixel"), true);
});

test("verdict: fewer frames with nothing else wrong is the sender", () => {
  assert.deepEqual(pick(verdict({ recvFps: 18 })), ["sender", "warn", "fps 18 of 30"]);
  assert.equal(verdict({ recvFps: 10 }).tone, "bad");
  assert.deepEqual(pick(verdict({ recvFps: 1 })), ["sender", "warn", "camera off or paused"]);
  const early = verdict({ recvFps: 10 }, { ticks: 2, fps: 30, height: 720 });
  assert.equal(early.kind, "ok", "no fps verdicts during warm-up");
  const cpu = verdict({ limitation: "cpu" });
  assert.deepEqual([cpu.kind, cpu.dir], ["sender", "out"]);
});

test("verdict: our ladder stepping down, or theirs, is adapting", () => {
  const down = verdict({ rung: 1, rungName: "480p", reason: "bandwidth low" });
  assert.deepEqual([down.kind, down.tone, down.culprit, down.dir], ["adapt", "warn", "bandwidth low · 480p", "out"]);
  assert.equal(verdict({ rung: 2, rungName: "360p", reason: "packet loss (already lowest)" }).tone, "bad");
  assert.equal(verdict({ rung: 1, rungName: "480p", reason: "holding (2/5 good)" }).kind, "adapt");
  const s1 = { strategy: "S1", rung: "", rungName: "browser", reason: "browser decides", limitation: "bandwidth" };
  assert.equal(verdict(s1).kind, "adapt");
  assert.deepEqual(pick(verdict({ recvHeight: 360 })), ["adapt", "warn", "they send 360p"]);
});

test("verdict: their outgoing-side loss (RTCP) is the wire, pointed at your video", () => {
  const v = verdict({ loss: 0.08 });
  assert.deepEqual([v.kind, v.tone, v.dir, v.culprit], ["wire", "bad", "out", "loss 8.0%"]);
});

test("grade: thresholds per metric", () => {
  assert.equal(grade("lossPct", 0.5), "ok");
  assert.equal(grade("lossPct", 3), "warn");
  assert.equal(grade("jitterMs", 61), "bad");
  assert.equal(grade("avSyncMs", -130), "bad");
  assert.equal(grade("psnr", 40), "ok");
  assert.equal(grade("psnr", 10), "");
  assert.equal(grade("jitterMs", null), "");
  assert.equal(grade("fps", 12, warm), "warn");
});

test("updateBase tracks peak fps (capped at 30) and height", () => {
  let base = {};
  const rows = [
    { recvFps: 24, recvHeight: 360 },
    { recvFps: 31, recvHeight: 720 },
    { recvFps: 10, recvHeight: 360 },
  ];
  for (const r of rows)
    base = updateBase(base, r);
  assert.deepEqual(base, { ticks: 3, fps: 30, height: 720 });
});

test("sparkPath right-aligns the series and breaks on gaps", () => {
  const d = sparkPath([0, 10, null, 10], { width: 59, height: 16, floor: 10 });
  assert.equal(d, "M56.0 15.0L57.0 1.0M59.0 1.0");
});

const pick = (v) => [v.kind, v.tone, v.culprit];

test("low PSNR during warm-up is not blamed on the pixel path", () => {
  const row = { recvLossPct: 0, recvFps: 30, recvHeight: 720, psnr: 26 };
  assert.notEqual(diagnose(row, { ticks: 1, fps: 30, height: 720 }).kind, "pixel");
  assert.equal(diagnose(row, { ticks: 10, fps: 30, height: 720 }).kind, "pixel");
});

test("low PSNR below full resolution is the sender adapting, not the pixel path", () => {
  const row = { recvLossPct: 0, recvFps: 30, recvHeight: 360, psnr: 26 };
  assert.notEqual(diagnose(row, { ticks: 10, fps: 30, height: 360 }).kind, "pixel");
});
