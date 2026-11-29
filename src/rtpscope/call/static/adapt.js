// adapt.js --> H1: pick a quality rung once a second from the sender's own stats.
//
// three parts, kept apart on purpose:
//   readStats(report, prev)          getStats() report --> a small flat object (pure)
//   decide(state, stats, strategy)   that object --> which rung, and why (pure, no browser needed)
//   startAdapter(pc, ...)            the timer that glues them to a real RTCPeerConnection
// the two pure ones are what tests/adapt.test.mjs runs on made-up traces.

// the ladder. rung 0 = best. scaleResolutionDownBy is applied to the 1280x720 source,
// maxBitrate caps the encoder (bits per second)
export const LADDER = [
  { name: "720p", maxBitrate: 1_200_000, scaleResolutionDownBy: 1 },
  { name: "480p", maxBitrate: 600_000, scaleResolutionDownBy: 1.5 },
  { name: "360p", maxBitrate: 300_000, scaleResolutionDownBy: 2 },
];

export const STRATEGIES = {
  S0: "fixed 720p (no adaptation, resolution pinned)",
  S1: "browser built-in (we never touch the encoder)",
  S2: "our ladder, bandwidth only",
  S3: "our ladder, bandwidth + delay",
};
export const DEFAULT_STRATEGY = "S2";

// the knobs, all in one place so the report can quote them
export const TUNING = {
  // step down when the bandwidth estimate can't carry the current rung (estimate < rung * DOWN_RATIO)
  downRatio: 0.9,
  // step down when more than this fraction of packets is lost (from the receiver's RTCP reports)
  lossDown: 0.05,
  // step up only after this many good ticks in a row (1 tick = 1 s) --> fast down, slow up
  upTicks: 5,
  // a good tick for climbing = the estimate is above what the current rung uses, with this headroom.
  // (not "can it carry the rung above": while we cap the encoder low, the estimate stays low too)
  upRatio: 1.1,
  // a climb that fails within the wait doubles the wait (5 --> 10 --> 20 --> 40 s), so a link
  // that sits between two rungs doesn't flap between them every few seconds
  maxUpTicks: 40,
  // S3 only: "delay is rising" = RTT more than this many ms above the lowest RTT seen
  rttRiseMs: 60,
};

// ---- pure part 1: stats

// getStats() report (or any iterable of stat objects) + the previous result --> flat numbers.
// bitrates come from byte counters, so they need two samples; the first tick has no bitrate.
export function readStats(report, prev = null) {
  const all = [...(report.values ? report.values() : report)];
  const byId = new Map(all.map((s) => [s.id, s]));
  const out = all.find((s) => s.type === "outbound-rtp" && s.kind === "video");
  const inb = all.find((s) => s.type === "inbound-rtp" && s.kind === "video");
  const audioIn = all.find((s) => s.type === "inbound-rtp" && s.kind === "audio");
  const remoteIn = all.find((s) => s.type === "remote-inbound-rtp" && s.kind === "video");
  // the candidate pair actually in use: via the transport, else the nominated succeeded one
  const transport = all.find((s) => s.type === "transport");
  const pair =
    byId.get(transport?.selectedCandidatePairId) ??
    all.find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");

  const t = (out ?? inb ?? pair ?? {}).timestamp ?? Date.now();
  const dt = prev ? (t - prev.t) / 1000 : 0;
  const rate = (now, before) => (dt > 0 && now != null && before != null ? ((now - before) * 8) / dt : null);

  const s = {
    t,
    // --- sending side (what decide() looks at)
    bytesSent: out?.bytesSent ?? null,
    sendBitrate: rate(out?.bytesSent, prev?.bytesSent),
    sendFps: out?.framesPerSecond ?? null,
    sendHeight: out?.frameHeight ?? null,
    limitation: out?.qualityLimitationReason ?? null,
    estimate: pair?.availableOutgoingBitrate ?? null,
    // RTT from the receiver's RTCP reports (every ~1 s, and they queue behind the video like
    // real media does); the ICE pair's RTT comes from rare small STUN checks, so only a fallback
    rttMs: rttMs(remoteIn, pair),
    loss: remoteIn?.fractionLost ?? null,
    // --- receiving side (what we measure)
    bytesReceived: inb?.bytesReceived ?? null,
    recvBitrate: rate(inb?.bytesReceived, prev?.bytesReceived),
    recvFps: inb?.framesPerSecond ?? null,
    recvHeight: inb?.frameHeight ?? null,
    framesDropped: inb?.framesDropped ?? null,
    freezeCount: inb?.freezeCount ?? null,
    jitterMs: inb?.jitter != null ? inb.jitter * 1000 : null,
    jbDelay: inb?.jitterBufferDelay ?? null,
    jbCount: inb?.jitterBufferEmittedCount ?? null,
    // --- received audio (counters, turned into per-tick numbers below)
    audioJitterMs: audioIn?.jitter != null ? audioIn.jitter * 1000 : null,
    audioLost: audioIn?.packetsLost ?? null,
    audioPackets: audioIn?.packetsReceived ?? null,
    audioConcealed: audioIn?.concealedSamples ?? null,
    audioSamples: audioIn?.totalSamplesReceived ?? null,
    // a/v sync from the receiver's own estimate: estimatedPlayoutTimestamp = the sender's capture
    // time (NTP, from the RTCP sender reports) of what is playing out right now, per track.
    // audio minus video, + = the picture shows an older instant than you hear = video behind
    avSyncMs:
      inb?.estimatedPlayoutTimestamp != null && audioIn?.estimatedPlayoutTimestamp != null
        ? audioIn.estimatedPlayoutTimestamp - inb.estimatedPlayoutTimestamp
        : null,
  };
  const delta = (k) => (s[k] != null && prev?.[k] != null ? s[k] - prev[k] : null);
  const lost = delta("audioLost");
  const got = delta("audioPackets");
  // share of audio packets lost / samples concealed (played as filler) during the last tick, %
  s.audioLossPct = lost != null && got != null && lost + got > 0 ? (100 * lost) / (lost + got) : null;
  const concealed = delta("audioConcealed");
  const samples = delta("audioSamples");
  s.audioConcealedPct = concealed != null && samples > 0 ? (100 * concealed) / samples : null;
  // average time a frame sat in the jitter buffer over the last tick
  const dDelay = s.jbDelay != null && prev?.jbDelay != null ? s.jbDelay - prev.jbDelay : null;
  const dCount = s.jbCount != null && prev?.jbCount != null ? s.jbCount - prev.jbCount : null;
  s.jitterBufferMs = dDelay != null && dCount > 0 ? (dDelay / dCount) * 1000 : null;
  // estimated one-way latency = half the round trip + time spent in the receive buffer.
  // not glass-to-glass (that needed the frame barcode, H2, which was cut)
  s.latencyMs = s.rttMs != null ? s.rttMs / 2 + (s.jitterBufferMs ?? 0) : null;
  return s;
}

function rttMs(remoteIn, pair) {
  const rtt = remoteIn?.roundTripTime ?? pair?.currentRoundTripTime;
  return rtt != null ? rtt * 1000 : null;
}

// ---- pure part 2: the decision

export function initialState() {
  return { rung: 0, goodTicks: 0, minRtt: null, wait: TUNING.upTicks, sinceUp: Infinity };
}

// (state, stats, strategy) --> { state, rung, reason }. never mutates its inputs.
// fast down: one bad tick drops a rung. slow up: `wait` good ticks in a row to climb one.
export function decide(state, stats, strategy = DEFAULT_STRATEGY) {
  if (strategy === "S0") return { state: { ...state, rung: 0 }, rung: 0, reason: "fixed" };
  if (strategy === "S1") return { state, rung: null, reason: "browser decides" };

  const rung = state.rung;
  const minRtt = stats.rttMs == null ? state.minRtt : Math.min(state.minRtt ?? Infinity, stats.rttMs);
  const sinceUp = state.sinceUp + 1;
  let wait = state.wait;
  const next = (newRung, goodTicks, reason, climbed = false) => ({
    state: { rung: newRung, goodTicks, minRtt, wait, sinceUp: climbed ? 0 : sinceUp },
    rung: newRung,
    reason,
  });
  const last = LADDER.length - 1;

  // why would this tick be bad?
  let bad = null;
  if (stats.estimate != null && stats.estimate < LADDER[rung].maxBitrate * TUNING.downRatio) bad = "bandwidth low";
  else if (stats.loss != null && stats.loss > TUNING.lossDown) bad = "packet loss";
  else if (strategy === "S3" && stats.rttMs != null && minRtt != null && stats.rttMs > minRtt + TUNING.rttRiseMs)
    bad = "delay rising";

  if (bad) {
    // the last climb didn't hold --> be twice as patient next time
    if (sinceUp <= wait) wait = Math.min(wait * 2, TUNING.maxUpTicks);
    if (rung < last) return next(rung + 1, 0, bad);
    return next(rung, 0, `${bad} (already lowest)`);
  }
  if (rung === 0) {
    // stable at the top for a while --> forget old failed climbs
    if (sinceUp > 2 * TUNING.maxUpTicks) wait = TUNING.upTicks;
    return next(0, 0, "ok");
  }

  // good tick: is the network carrying more than this rung needs?
  const headroom = stats.estimate == null || stats.estimate >= LADDER[rung].maxBitrate * TUNING.upRatio;
  if (!headroom) return next(rung, 0, "holding (no headroom)");
  const goodTicks = state.goodTicks + 1;
  if (goodTicks >= wait) return next(rung - 1, 0, "climbing", true);
  return next(rung, goodTicks, `holding (${goodTicks}/${wait} good)`);
}

// ---- the browser glue (not pure)

async function applyRung(sender, rung, strategy) {
  const params = sender.getParameters();
  if (!params.encodings?.length) return false;
  const r = LADDER[rung];
  params.encodings[0].maxBitrate = r.maxBitrate;
  params.encodings[0].scaleResolutionDownBy = r.scaleResolutionDownBy;
  // S0 = the "no adaptation" baseline: keep 720p even when the network can't carry it
  if (strategy === "S0") params.degradationPreference = "maintain-resolution";
  try {
    await sender.setParameters(params);
  } catch (err) {
    // older chrome rejects degradationPreference, retry without it
    delete params.degradationPreference;
    await sender.setParameters(params);
  }
  return true;
}

// once a second: getStats --> decide --> setParameters (only when the rung changes) --> onTick(row)
export function startAdapter(pc, { strategy = DEFAULT_STRATEGY, intervalMs = 1000, onTick = () => {}, probe = null } = {}) {
  let state = initialState();
  let prev = null;
  let applied = null;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || pc.connectionState !== "connected") return;
    busy = true;
    try {
      const stats = readStats(await pc.getStats(), prev);
      prev = stats;
      const d = decide(state, stats, strategy);
      state = d.state;
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (sender && d.rung != null && d.rung !== applied && (await applyRung(sender, d.rung, strategy))) applied = d.rung;
      onTick({
        ...stats,
        strategy,
        rung: d.rung ?? "",
        rungName: d.rung != null ? LADDER[d.rung].name : "browser",
        reason: d.reason,
        psnr: probe ? probe() : null,
      });
    } catch (err) {
      console.warn("adapter tick failed", err);
    } finally {
      busy = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
