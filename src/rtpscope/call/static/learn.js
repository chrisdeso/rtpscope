export const GLOSSARY = {
  recvKbps: {
    title: "Video bitrate",
    body: "How many bits of their video reach you each second. More bits usually means a sharper picture. It drops when their sender cuts back to fit the network.",
    normal: "About 1.2 Mb/s at 720p, 600 kb/s at 480p, 300 kb/s at 360p.",
    source: "inbound-rtp bytesReceived, change per second",
  },
  fps: {
    title: "Frame rate",
    body: "Frames of their video your browser decodes each second. Below about 15 the motion looks choppy.",
    normal: "30 fps from a camera or the test pattern.",
    source: "inbound-rtp framesPerSecond",
  },
  lossPct: {
    title: "Packet loss",
    body: "The share of their video packets that never reached you. Video travels as RTP packets of about 1,200 bytes. A lost packet leaves a hole in a frame until the sender resends it (a NACK asks for that) or sends a fresh keyframe (a PLI asks for that).",
    normal: "Under 1%. Above 5% the picture breaks up or freezes.",
    source: "inbound-rtp packetsLost and packetsReceived, change per second",
  },
  jitterMs: {
    title: "Jitter",
    body: "How unevenly their packets arrive. The sender spaces packets evenly, but router queues hold some longer than others. Your browser keeps a jitter buffer to even them out again, and that buffer adds delay.",
    normal: "Under 30 ms. Above 60 ms the buffer has to grow a lot.",
    source: "inbound-rtp jitter (RFC 3550 interarrival jitter)",
  },
  latencyMs: {
    title: "Delay",
    body: "An estimate of how old their video is when you see it: half the round-trip time plus the time packets wait in your jitter buffer. Camera, encode and decode time are left out, so the real figure is higher.",
    normal: "Under 150 ms feels live. Above 300 ms people start talking over each other.",
    source: "rtt / 2 + jitterBufferDelay / jitterBufferEmittedCount",
  },
  psnr: {
    title: "Quality (PSNR)",
    body: "Compares the colour bars in their test pattern with the bars you received. Higher means closer to what they sent. It only means something when they send the test pattern, so camera tiles show a dash.",
    normal: "Above 33 dB looks clean. Below 28 dB has visible blocks or blur.",
    source: "quality.js, read from the video frame on a canvas",
  },
  rttMs: {
    title: "Round-trip time",
    body: "How long a packet takes to reach them and come back. The browsers measure it from RTCP reports and from ICE checks.",
    normal: "Under 100 ms on most networks. The relay adds a little.",
    source: "remote-inbound-rtp roundTripTime, or candidate-pair currentRoundTripTime",
  },
  bufferMs: {
    title: "Jitter buffer",
    body: "How long their packets wait in your browser before playback. The browser grows the buffer when jitter rises, trading delay for smooth video.",
    normal: "Tens of milliseconds on a calm network.",
    source: "inbound-rtp jitterBufferDelay / jitterBufferEmittedCount, change per second",
  },
  freezes: {
    title: "Freezes and dropped frames",
    body: "A freeze is a pause in their video longer than a few frames. A dropped frame arrived but was thrown away before display, usually because the decoder or the page fell behind.",
    normal: "Zero. Freezes with loss point at the network. Freezes without loss point at the decode and render side.",
    source: "inbound-rtp freezeCount and framesDropped",
  },
  avSyncMs: {
    title: "Audio/video offset",
    body: "How far their audio plays ahead of or behind their video. The browser lines them up using timestamps from RTCP sender reports.",
    normal: "Within 45 ms nobody notices. Past 125 ms lips and voice drift apart.",
    source: "estimatedPlayoutTimestamp, audio minus video",
  },
  audio: {
    title: "Audio jitter and loss",
    body: "The same measures as for video, on their audio stream. Lost audio is filled in by concealment, where the browser stretches or invents a few milliseconds of sound.",
    normal: "Loss under 1%, concealment under a few percent.",
    source: "inbound-rtp (audio) jitter, packetsLost, concealedSamples",
  },
  estimate: {
    title: "Bandwidth estimate",
    body: "How many bits per second your browser thinks it can send to them without building a queue. It comes from congestion control (Google Congestion Control in Chrome), which watches how packet arrival times stretch out in the receiver's feedback.",
    normal: "Above 1.3 Mb/s leaves room for 720p.",
    source: "candidate-pair availableOutgoingBitrate (missing in Firefox)",
  },
  limitation: {
    title: "Limited by",
    body: "Why the browser is sending less than it was asked to. 'bandwidth' means the estimate is too low. 'cpu' means your encoder can't keep up.",
    normal: "none",
    source: "outbound-rtp qualityLimitationReason",
  },
  outLoss: {
    title: "Loss on your video",
    body: "The share of your video packets they did not receive, reported back to you in RTCP receiver reports.",
    normal: "Under 1%.",
    source: "remote-inbound-rtp fractionLost",
  },
  ladder: {
    title: "Adaptation ladder",
    body: "rtpscope sends your video at one of three rungs: 720p, 480p or 360p. S2 steps down when the bandwidth estimate drops below the rung. S3 also steps down when delay rises. Both climb back after a few good seconds. S0 never moves and S1 leaves it to the browser.",
    normal: "The top rung (three bars) on a good network.",
    source: "adapt.js decide(), applied with RTCRtpSender.setParameters",
  },
  wire: {
    title: "Network problem (wire path)",
    body: "Packets are getting lost, delayed or reordered between you. Nothing on either computer can fix that, but the sender can send less.",
    normal: "",
    source: "verdict from loss, jitter and delay",
  },
  pixel: {
    title: "Render problem (pixel path)",
    body: "Packets arrive fine, but the video still freezes, drops frames or looks worse. The problem is in decoding or drawing, often a busy CPU or a background tab.",
    normal: "",
    source: "verdict from freezes, dropped frames and PSNR with no loss",
  },
  sender: {
    title: "Sender-limited",
    body: "The network and your decoder look fine, but fewer frames are coming in. Their camera, CPU or encoder is holding them back.",
    normal: "",
    source: "verdict from frame rate and qualityLimitationReason",
  },
  adapt: {
    title: "Adapting",
    body: "One side lowered its resolution or bitrate to fit the network. The call is working as designed, so the panel shows this as a warning.",
    normal: "",
    source: "verdict from the ladder and frame height",
  },
};

export const HOW_STEPS = [
  {
    title: "Find each other",
    body: "Two browsers can't call each other without help. Each one sends an offer or an answer (an SDP text listing its codecs and how to reach it) to this server, which passes it on. The server never sees your audio or video.",
  },
  {
    title: "Find a path",
    body: "Most computers sit behind a router that hides their address (NAT). Each browser collects candidate addresses: its local one, its public one as seen by a STUN server, and one on a TURN relay. ICE tests pairs of them and keeps one that works.",
  },
  {
    title: "Lock it",
    body: "The browsers run a DTLS handshake over that path and derive keys for SRTP. Audio and video are encrypted between the two browsers, including when they pass through the relay.",
  },
  {
    title: "Send and adapt",
    body: "Video goes out as RTP packets. The receiver reports loss and arrival times back over RTCP, and the sender's bandwidth estimate moves with them. When it falls, rtpscope moves your video down a rung: 720p, 480p, 360p.",
  },
];

export const FACTS = [
  "In a mesh call your browser sends its own copy of your video to each person. A room of 10 means 9 uploads, so rooms stop at 10.",
  "This server only passes messages while you connect. After that your video goes straight to the other browsers, or through the relay when it has to.",
  "Your video is cut into packets of about 1,200 bytes. At 720p that is around 125 packets per second to each person.",
  "Receivers send feedback over RTCP many times a second. The sender uses it to estimate how much bandwidth it has.",
  "Press S to show or hide the numbers on each tile. Click any label in them to see what it measures.",
  "The dots behind the tiles are your real packets: one dot per 4 video or 5 audio packets. Red ones were lost and amber ones were resent. Press P to hide them.",
];

export const CONNECT_STEPS = [
  { label: "Swapping offers", title: "Offer and answer (SDP) going through the signalling server" },
  { label: "Gathering addresses", title: "ICE collects local, STUN and TURN candidate addresses" },
  { label: "Testing paths", title: "ICE sends checks over pairs of addresses to find one that works" },
  { label: "Encrypting", title: "DTLS handshake, then SRTP keys" },
  { label: "Waiting for video", title: "First RTP packets, then the first decoded frame" },
];

export function connectStage({ local, remote, ice, conn, playing }) {
  if (playing) return CONNECT_STEPS.length;
  if (conn === "connected") return 4;
  if (ice === "connected" || ice === "completed") return 3;
  if (ice === "checking") return 2;
  if (local && remote) return 1;
  return 0;
}

const PATHS = {
  direct: {
    badge: "direct",
    phrase: "directly",
    title: "Direct path",
    body: "Your browsers reached each other at their own local addresses. That happens on the same Wi-Fi or LAN, or on one computer.",
    hops: ["You", "Them"],
  },
  nat: {
    badge: "via NAT",
    phrase: "through NAT",
    title: "Through NAT",
    body: "At least one of you is behind a router that shares one public address (NAT). A STUN server told each browser its public address, and the browsers sent packets straight to those addresses. No server carries the media.",
    hops: ["You", "Router", "Router", "Them"],
  },
  relay: {
    badge: "relayed",
    phrase: "through the TURN relay",
    title: "Relayed through TURN",
    body: "No direct path worked, or ?relay=1 forced the relay. Media goes through the TURN server, which forwards the encrypted packets without being able to read them. The extra hop adds some delay.",
    hops: ["You", "TURN relay", "Them"],
  },
};

export function pathInfo(row = {}) {
  const types = [row.localType, row.remoteType];
  if (!row.localType && !row.remoteType) return null;
  const natty = types.includes("srflx") || (types.includes("prflx") && !row.pathPrivate);
  const kind = types.includes("relay") ? "relay" : natty ? "nat" : "direct";
  const transport = kind === "relay" ? row.relayProtocol || row.protocol : row.protocol;
  return { kind, transport: transport || "", ...PATHS[kind] };
}

export function securityLine(row = {}) {
  if (!row.srtpCipher && !row.tlsVersion) return "Encrypted with DTLS-SRTP.";
  const tls = row.tlsVersion ? ` (DTLS ${tlsName(row.tlsVersion)})` : "";
  return `Encrypted with SRTP${row.srtpCipher ? ` ${row.srtpCipher}` : ""}${tls}.`;
}

function tlsName(hex) {
  return { FEFD: "1.2", FEFC: "1.3", "0304": "1.3", "0303": "1.2" }[String(hex).toUpperCase()] ?? hex;
}

const PLI_GAP_MS = 10_000;
const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

export function narrate(prev = {}, row = {}, verdict = null, name = "them") {
  const events = [];
  const next = { ...prev };
  const t = num(row.t) ?? 0;

  const path = pathInfo(row);
  if (path) {
    const key = `${path.kind}/${path.transport}`;
    const how = `${path.phrase}${path.transport ? ` over ${path.transport}` : ""}`;
    if (!prev.path) events.push(`Connected to ${name} ${how}`);
    else if (prev.path !== key) events.push(`Path to ${name} changed, now ${how}`);
    next.path = key;
  }

  const rung = num(row.rung);
  if (rung != null && prev.rung != null && rung !== prev.rung) {
    events.push(
      rung > prev.rung
        ? `Your video to ${name} dropped to ${row.rungName} (${row.reason})`
        : `Your video to ${name} went back up to ${row.rungName}`,
    );
  }
  if (rung != null) next.rung = rung;

  for (const [key, text] of [
    ["pliReceived", `${name} asked you for a fresh keyframe (PLI) after losing packets`],
    ["pliSent", `You asked ${name} for a fresh keyframe (PLI) after losing packets`],
  ]) {
    const v = num(row[key]);
    const at = `${key}At`;
    if (v != null && prev[key] != null && v > prev[key] && t - (prev[at] ?? -Infinity) >= PLI_GAP_MS) {
      events.push(text);
      next[at] = t;
    }
    if (v != null) next[key] = v;
  }

  const kind = verdict?.kind;
  if (kind && kind !== "idle" && kind !== "adapt") {
    if (kind !== prev.kind) {
      if (kind === "ok" && prev.kind) events.push(`${name}'s video looks healthy again`);
      else if (kind !== "ok") events.push(`${name}'s video: ${GLOSSARY[kind].title.toLowerCase()}, ${verdict.culprit}`);
    }
    next.kind = kind;
  }
  return { state: next, events };
}
