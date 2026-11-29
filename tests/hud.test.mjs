// hud.test.mjs --> the tile's live numbers come straight from the adapter row
import assert from "node:assert/strict";
import { test } from "node:test";

import { hudText } from "../src/rtpscope/call/static/hud.js";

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
