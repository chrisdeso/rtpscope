import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivate } from "../src/rtpscope/call/static/adapt.js";
import {
  CONNECT_STEPS,
  FACTS,
  GLOSSARY,
  HOW_STEPS,
  connectStage,
  narrate,
  pathInfo,
  securityLine,
} from "../src/rtpscope/call/static/learn.js";

test("pathInfo: host pair is direct, srflx is NAT, any relay wins", () => {
  assert.equal(pathInfo({}), null);
  assert.equal(pathInfo({ localType: "host", remoteType: "host", protocol: "udp" }).kind, "direct");
  assert.equal(pathInfo({ localType: "srflx", remoteType: "host" }).kind, "nat");
  const relay = pathInfo({ localType: "relay", remoteType: "srflx", protocol: "udp", relayProtocol: "tcp" });
  assert.equal(relay.kind, "relay");
  assert.equal(relay.transport, "tcp");
});

test("pathInfo: prflx on private addresses stays direct", () => {
  assert.equal(pathInfo({ localType: "host", remoteType: "prflx", pathPrivate: true }).kind, "direct");
  assert.equal(pathInfo({ localType: "host", remoteType: "prflx", pathPrivate: false }).kind, "nat");
});

test("isPrivate: RFC 1918, loopback, link-local, mDNS, ULA", () => {
  const local = ["10.1.2.3", "192.168.0.4", "172.20.1.1", "127.0.0.1", "169.254.9.9", "abc.local", "::1", "fd00::1"];
  for (const a of [...local, "fe80::2", null]) assert.equal(isPrivate(a), true, a);
  for (const a of ["8.8.8.8", "172.32.0.1", "2001:db8::1", "5.161.1.1"]) assert.equal(isPrivate(a), false, a);
});

test("connectStage walks signalling, ICE, DTLS, media", () => {
  assert.equal(connectStage({}), 0);
  assert.equal(connectStage({ local: true, remote: true, ice: "new" }), 1);
  assert.equal(connectStage({ local: true, remote: true, ice: "checking" }), 2);
  assert.equal(connectStage({ ice: "connected", conn: "connecting" }), 3);
  assert.equal(connectStage({ ice: "connected", conn: "connected" }), 4);
  assert.equal(connectStage({ playing: true }), CONNECT_STEPS.length);
});

test("narrate: path once, rung moves, PLI rate-limited, verdict changes", () => {
  const row = (extra) => ({
    t: 0,
    localType: "host",
    remoteType: "host",
    protocol: "udp",
    rung: 0,
    rungName: "720p",
    reason: "ok",
    ...extra,
  });
  let s = {};
  let out = narrate(s, row({ pliReceived: 0 }), { kind: "ok" }, "Bo");
  assert.deepEqual(out.events, ["Connected to Bo directly over udp"]);
  s = out.state;

  const drop = row({ t: 1000, rung: 1, rungName: "480p", reason: "bandwidth low", pliReceived: 1 });
  out = narrate(s, drop, { kind: "ok" }, "Bo");
  assert.deepEqual(out.events, [
    "Your video to Bo dropped to 480p (bandwidth low)",
    "Bo asked you for a fresh keyframe (PLI) after losing packets",
  ]);
  s = out.state;

  out = narrate(s, row({ t: 2000, rung: 1, pliReceived: 2 }), { kind: "wire", culprit: "loss 6.0%" }, "Bo");
  assert.deepEqual(out.events, ["Bo's video: network problem (wire path), loss 6.0%"]);
  s = out.state;

  const back = row({ t: 13_000, rung: 0, rungName: "720p", pliReceived: 3, localType: "relay" });
  out = narrate(s, back, { kind: "ok" }, "Bo");
  assert.deepEqual(out.events, [
    "Path to Bo changed, now through the TURN relay over udp",
    "Your video to Bo went back up to 720p",
    "Bo asked you for a fresh keyframe (PLI) after losing packets",
    "Bo's video looks healthy again",
  ]);
});

test("narrate ignores idle and adapt verdicts", () => {
  const out = narrate({}, {}, { kind: "adapt", culprit: "x" });
  assert.deepEqual(out.events, []);
  assert.equal(out.state.kind, undefined);
});

test("securityLine names the cipher and DTLS version", () => {
  assert.equal(securityLine({}), "Encrypted with DTLS-SRTP.");
  assert.equal(
    securityLine({ srtpCipher: "AES_CM_128_HMAC_SHA1_80", tlsVersion: "FEFD" }),
    "Encrypted with SRTP AES_CM_128_HMAC_SHA1_80 (DTLS 1.2).",
  );
});

test("copy avoids the characters the tropes pass strips", () => {
  const text = JSON.stringify([GLOSSARY, HOW_STEPS, FACTS, CONNECT_STEPS]);
  for (const ch of ["—", "→", "…", "“", "”", "’"]) assert.ok(!text.includes(ch), ch);
});
