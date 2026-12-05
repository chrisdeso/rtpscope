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

export const TUNING = {
  downRatio: 0.9,
  lossDown: 0.05,
  upTicks: 5,
  upRatio: 1.1,
  maxUpTicks: 40,
  rttRiseMs: 60,
};

export function readStats(report, prev = null) {
  const all = [...(report.values ? report.values() : report)];
  const byId = new Map(all.map((s) => [s.id, s]));
  const out = all.find((s) => s.type === "outbound-rtp" && s.kind === "video");
  const inb = all.find((s) => s.type === "inbound-rtp" && s.kind === "video");
  const audioIn = all.find((s) => s.type === "inbound-rtp" && s.kind === "audio");
  const audioOut = all.find((s) => s.type === "outbound-rtp" && s.kind === "audio");
  const remoteIn = all.find((s) => s.type === "remote-inbound-rtp" && s.kind === "video");
  const transport = all.find((s) => s.type === "transport");
  const pair =
    byId.get(transport?.selectedCandidatePairId) ??
    all.find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");

  const localCand = byId.get(pair?.localCandidateId);
  const remoteCand = byId.get(pair?.remoteCandidateId);
  const t = (out ?? inb ?? pair ?? {}).timestamp ?? Date.now();
  const dt = prev ? (t - prev.t) / 1000 : 0;
  const rate = (now, before) => (dt > 0 && now != null && before != null ? ((now - before) * 8) / dt : null);

  const s = {
    t,
    bytesSent: out?.bytesSent ?? null,
    sendBitrate: rate(out?.bytesSent, prev?.bytesSent),
    sendFps: out?.framesPerSecond ?? null,
    sendHeight: out?.frameHeight ?? null,
    limitation: out?.qualityLimitationReason ?? null,
    estimate: pair?.availableOutgoingBitrate ?? null,
    rttMs: rttMs(remoteIn, pair),
    loss: remoteIn?.fractionLost ?? null,
    bytesReceived: inb?.bytesReceived ?? null,
    recvBitrate: rate(inb?.bytesReceived, prev?.bytesReceived),
    recvFps: inb?.framesPerSecond ?? null,
    recvHeight: inb?.frameHeight ?? null,
    framesDropped: inb?.framesDropped ?? null,
    framesDecoded: inb?.framesDecoded ?? null,
    freezeCount: inb?.freezeCount ?? null,
    videoLost: inb?.packetsLost ?? null,
    videoPackets: inb?.packetsReceived ?? null,
    videoSent: out?.packetsSent ?? null,
    audioSent: audioOut?.packetsSent ?? null,
    retxSent: out?.retransmittedPacketsSent ?? null,
    jitterMs: inb?.jitter != null ? inb.jitter * 1000 : null,
    jbDelay: inb?.jitterBufferDelay ?? null,
    jbCount: inb?.jitterBufferEmittedCount ?? null,
    audioJitterMs: audioIn?.jitter != null ? audioIn.jitter * 1000 : null,
    audioLost: audioIn?.packetsLost ?? null,
    audioPackets: audioIn?.packetsReceived ?? null,
    audioConcealed: audioIn?.concealedSamples ?? null,
    audioSamples: audioIn?.totalSamplesReceived ?? null,
    avSyncMs:
      inb?.estimatedPlayoutTimestamp != null && audioIn?.estimatedPlayoutTimestamp != null
        ? audioIn.estimatedPlayoutTimestamp - inb.estimatedPlayoutTimestamp
        : null,
    localType: localCand?.candidateType ?? null,
    remoteType: remoteCand?.candidateType ?? null,
    protocol: localCand?.protocol ?? null,
    relayProtocol: localCand?.relayProtocol ?? null,
    pathPrivate:
      localCand || remoteCand ? [localCand, remoteCand].every((c) => !c || isPrivate(c.address ?? c.ip)) : null,
    pliSent: inb?.pliCount ?? null,
    pliReceived: out?.pliCount ?? null,
    nackReceived: out?.nackCount ?? null,
    srtpCipher: transport?.srtpCipher ?? null,
    tlsVersion: transport?.tlsVersion ?? null,
  };
  const delta = (k) => (s[k] != null && prev?.[k] != null ? s[k] - prev[k] : null);
  const lost = delta("audioLost");
  const got = delta("audioPackets");
  s.audioLossPct = lost != null && got != null && lost + got > 0 ? (100 * lost) / (lost + got) : null;
  const vLost = delta("videoLost") != null ? Math.max(delta("videoLost"), 0) : null;
  const vGot = delta("videoPackets");
  s.recvLossPct = vLost != null && vGot != null && vLost + vGot > 0 ? (100 * vLost) / (vLost + vGot) : null;
  s.dropped = delta("framesDropped");
  s.freezes = delta("freezeCount");
  const decoded = delta("framesDecoded");
  s.decodeFps = decoded != null && dt > 0 ? decoded / dt : null;
  const concealed = delta("audioConcealed");
  const samples = delta("audioSamples");
  s.audioConcealedPct = concealed != null && samples > 0 ? (100 * concealed) / samples : null;
  const dDelay = s.jbDelay != null && prev?.jbDelay != null ? s.jbDelay - prev.jbDelay : null;
  const dCount = s.jbCount != null && prev?.jbCount != null ? s.jbCount - prev.jbCount : null;
  s.jitterBufferMs = dDelay != null && dCount > 0 ? (dDelay / dCount) * 1000 : null;
  s.latencyMs = s.rttMs != null ? s.rttMs / 2 + (s.jitterBufferMs ?? 0) : null;
  return s;
}

export function isPrivate(address) {
  if (!address) return true;
  const a = String(address).toLowerCase();
  return (
    a.endsWith(".local") ||
    /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a) ||
    a === "::1" ||
    /^f[cd]/.test(a) ||
    a.startsWith("fe80")
  );
}

function rttMs(remoteIn, pair) {
  const rtt = remoteIn?.roundTripTime ?? pair?.currentRoundTripTime;
  return rtt != null ? rtt * 1000 : null;
}

export function initialState() {
  return { rung: 0, goodTicks: 0, minRtt: null, wait: TUNING.upTicks, sinceUp: Infinity };
}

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

  let bad = null;
  if (stats.estimate != null && stats.estimate < LADDER[rung].maxBitrate * TUNING.downRatio) bad = "bandwidth low";
  else if (stats.loss != null && stats.loss > TUNING.lossDown) bad = "packet loss";
  else if (strategy === "S3" && stats.rttMs != null && minRtt != null && stats.rttMs > minRtt + TUNING.rttRiseMs)
    bad = "delay rising";

  if (bad) {
    if (sinceUp <= wait) wait = Math.min(wait * 2, TUNING.maxUpTicks);
    if (rung < last) return next(rung + 1, 0, bad);
    return next(rung, 0, `${bad} (already lowest)`);
  }
  if (rung === 0) {
    if (sinceUp > 2 * TUNING.maxUpTicks) wait = TUNING.upTicks;
    return next(0, 0, "ok");
  }

  const headroom = stats.estimate == null || stats.estimate >= LADDER[rung].maxBitrate * TUNING.upRatio;
  if (!headroom) return next(rung, 0, "holding (no headroom)");
  const goodTicks = state.goodTicks + 1;
  if (goodTicks >= wait) return next(rung - 1, 0, "climbing", true);
  return next(rung, goodTicks, `holding (${goodTicks}/${wait} good)`);
}

async function applyRung(sender, rung, strategy) {
  const params = sender.getParameters();
  if (!params.encodings?.length) return false;
  const r = LADDER[rung];
  params.encodings[0].maxBitrate = r.maxBitrate;
  params.encodings[0].scaleResolutionDownBy = r.scaleResolutionDownBy;
  if (strategy === "S0") params.degradationPreference = "maintain-resolution";
  try {
    await sender.setParameters(params);
  } catch (err) {
    delete params.degradationPreference;
    await sender.setParameters(params);
  }
  return true;
}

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
