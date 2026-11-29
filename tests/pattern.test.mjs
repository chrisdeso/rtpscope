// pattern.test.mjs --> the browser's barcode must match what the python receiver decodes
import assert from "node:assert/strict";
import { test } from "node:test";

import { PATTERN, barcodeBits, crc8, drawMarkers } from "../src/rtpscope/call/static/pattern.js";

test("barcode bits match receiver/pattern.py for the same clock", () => {
  // python: "".join(map(str, pattern.barcode_bits(1762871234567)))
  const expected = "1001100110100111001101010000010100000000011101100100";
  assert.equal(barcodeBits(1_762_871_234_567).join(""), expected);
  assert.equal(barcodeBits(0).length, PATTERN.cells);
});

test("crc8 catches a flipped bit", () => {
  const bits = barcodeBits(1_762_871_234_567).slice(2, 44);
  const flipped = bits.map((b, i) => (i === 10 ? 1 - b : b));
  assert.equal(crc8(bits), 100); // same value python's crc8 gives
  assert.notEqual(crc8(flipped), crc8(bits));
});

test("flash square is white only in the first flashMs of each second", () => {
  const fills = [];
  const ctx = {
    set fillStyle(v) {
      this.style = v;
    },
    fillRect(x, y, w, h) {
      fills.push({ style: this.style, x, y, w, h });
    },
  };
  drawMarkers(ctx, 1280, 720, 5_000_050);
  const flash = fills.at(-1);
  assert.equal(flash.style, "#fff");
  assert.deepEqual([flash.x, flash.y], [Math.round(0.86 * 1280), Math.round(0.1 * 720)]);
  fills.length = 0;
  drawMarkers(ctx, 1280, 720, 5_000_500);
  assert.equal(fills.at(-1).style, "#000");
  // one column per barcode cell, plus the flash square
  assert.equal(fills.length, PATTERN.cells + 1);
});
