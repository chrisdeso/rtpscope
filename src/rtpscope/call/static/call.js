import { DEFAULT_STRATEGY, STRATEGIES, startAdapter } from "./adapt.js";
import { renderHud } from "./hud.js";
import { closeExplain, explain } from "./explain.js";
import { createFlow } from "./packets.js";
import { CONNECT_STEPS, FACTS, HOW_STEPS, connectStage, narrate, pathInfo, securityLine } from "./learn.js";
import { drawMarkers, patternAudio } from "./pattern.js";
import { drawBars, makeProbe } from "./quality.js";

const VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const RELAY_ONLY = params.has("relay");
const MIC_ON = params.get("mic") === "on";
const CAM_ON = params.get("cam") === "on";
let strategy = STRATEGIES[params.get("strategy")] ? params.get("strategy") : DEFAULT_STRATEGY;

const peers = new Map();
let ws = null;
let localStream = null;
let localTile = null;
let stopPattern = null;
let iceServers = [];
let inbox = Promise.resolve();

function startPattern(label) {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  let frame = 0;
  const draw = () => {
    const ms = Date.now();
    drawBars(ctx, w, h);
    drawMarkers(ctx, w, h, ms);
    ctx.fillStyle = "#111";
    ctx.fillRect(0, h * 0.75, w, h * 0.25);
    ctx.fillStyle = "#fff";
    ctx.fillRect((frame * 8) % w, h * 0.75, 24, h * 0.25);
    ctx.textAlign = "right";
    ctx.font = "bold 44px monospace";
    ctx.fillText(`${label}  #${frame}`, w - 40, h * 0.86);
    ctx.font = "32px monospace";
    ctx.fillText(new Date(ms).toISOString().slice(11, 23), w - 40, h * 0.95);
    frame++;
  };
  draw();
  const timer = setInterval(draw, 1000 / 30);
  stopPattern = () => clearInterval(timer);
  return canvas.captureStream(30);
}

async function getMedia(usePattern, name) {
  if (!window.isSecureContext) {
    toast("The camera needs HTTPS or localhost, so you get a test pattern");
    usePattern = true;
  }
  if (!usePattern) {
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ video: VIDEO, audio: true }), pattern: false };
    } catch (err) {
      toast(`Camera unavailable (${err.name}), so you get a test pattern`);
    }
  }
  const stream = startPattern(name);
  const stopVideo = stopPattern;
  const stopAudio = await patternAudio(stream);
  stopPattern = () => {
    stopVideo();
    stopAudio();
  };
  return { stream, pattern: true };
}

function send(message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

async function join(room, name, usePattern) {
  const media = await getMedia(usePattern, name);
  localStream = media.stream;
  localTile = addTile(`${name} (you)`, localStream, { local: true, pattern: media.pattern, initial: name });
  flow.setLocal(localTile);
  const micOn = media.pattern || MIC_ON;
  localStream.getAudioTracks().forEach((t) => (t.enabled = micOn));
  setPressed("mic", micOn);
  const camOn = media.pattern || CAM_ON;
  localStream.getVideoTracks().forEach((t) => (t.enabled = camOn));
  setPressed("cam", camOn);
  if (!micOn || !camOn) toast("You're in with mic and camera off. Press M or V to turn them on.");

  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  setConn("connecting");
  ws.onopen = () => send({ type: "join", room, name });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    inbox = inbox.then(() => onMessage(message, room)).catch((err) => console.error(err));
  };
  ws.onclose = () => {
    setConn("closed");
    leave();
    showJoinError("Lost the connection to the server. Join again when you're ready.");
  };
}

async function onMessage(message, room) {
  switch (message.type) {
    case "welcome":
      iceServers = message.iceServers ?? [];
      setConn("open");
      showCall(room);
      for (const p of message.peers) {
        const peer = connect(p.id, p.name);
        await peer.pc.setLocalDescription();
        send({ type: "signal", to: p.id, data: { sdp: peer.pc.localDescription } });
        renderSteps(peer);
      }
      break;
    case "peer-joined":
      connect(message.id, message.name);
      toast(`${message.name} joined`);
      break;
    case "signal":
      await onSignal(message.from, message.data);
      break;
    case "peer-left":
      if (peers.has(message.id)) toast(`${peers.get(message.id).name} left`);
      hangup(message.id);
      break;
    case "error":
      showJoinError(message.reason);
      leave();
      break;
  }
}

async function onSignal(from, data) {
  const peer = peers.get(from);
  if (!peer || !data) return;
  const { pc } = peer;
  if (data.sdp) {
    await pc.setRemoteDescription(data.sdp);
    if (data.sdp.type === "offer") {
      await pc.setLocalDescription();
      send({ type: "signal", to: from, data: { sdp: pc.localDescription } });
    }
    renderSteps(peer);
  } else if (data.candidate) {
    await pc.addIceCandidate(data.candidate);
  }
}

function connect(id, name) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: RELAY_ONLY ? "relay" : "all" });
  for (const track of localStream.getTracks()) pc.addTrack(track, localStream);

  const tile = addTile(name, null, { initial: name });
  const peer = { name, pc, tile, stopAdapter: null, found: 0, story: {}, row: null };
  peers.set(id, peer);
  updateWaiting();
  renderSteps(peer);
  tile.querySelector("video").addEventListener("playing", () => renderSteps(peer));
  tile.querySelector(".path").onclick = (e) => showPath(e.currentTarget, peer);

  pc.onicecandidate = ({ candidate }) => {
    if (!candidate) return;
    peer.found++;
    renderSteps(peer);
    send({ type: "signal", to: id, data: { candidate } });
  };
  pc.oniceconnectionstatechange = () => renderSteps(peer);
  pc.ontrack = ({ streams }) => attach(tile, streams[0]);
  pc.onconnectionstatechange = () => {
    tile.querySelector(".dot").className = `dot ${pc.connectionState}`;
    tile.classList.toggle("failed", pc.connectionState === "failed");
    tile.querySelector(".avatar .state").textContent = CONN_TEXT[pc.connectionState] ?? "";
    renderSteps(peer);
    if (pc.connectionState === "disconnected") feed(`Lost the path to ${name}, ICE is checking it again`);
    if (pc.connectionState === "failed") feed(`No working path to ${name}`);
    if (pc.connectionState === "connected" && !peer.stopAdapter) {
      const probe = makeProbe(tile.querySelector("video"));
      peer.stopAdapter = startAdapter(pc, { strategy, probe, onTick: (row) => onStats(id, tile, row) });
    }
    if (pc.connectionState === "failed") toast(`Couldn't reach ${name}. The network might need TURN.`);
  };
  return peer;
}

function hangup(id) {
  const peer = peers.get(id);
  if (!peer) return;
  peer.stopAdapter?.();
  peer.pc.close();
  flow.remove(id);
  peer.tile.remove();
  peers.delete(id);
  updateWaiting();
}

function leave() {
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  for (const id of [...peers.keys()]) hangup(id);
  localStream?.getTracks().forEach((track) => track.stop());
  localStream = null;
  stopPattern?.();
  stopPattern = null;
  localTile?.remove();
  localTile = null;
  $("grid").replaceChildren();
  $("feed").replaceChildren();
  flow.clear();
  closeExplain();
  inbox = Promise.resolve();
  setConn("");
  clearInterval(clockTimer);
  $("call").hidden = true;
  $("lobby").hidden = false;
  $("room-pill").hidden = true;
  $("clock").hidden = true;
  if ($("shortcuts").open) $("shortcuts").close();
  setPressed("mic", true);
  setPressed("cam", true);
  document.title = "rtpscope call";
  setBusy(false);
  refreshMeetings();
}

const CONN_TEXT = { failed: "Couldn't connect", disconnected: "Reconnecting..." };

function renderSteps(peer) {
  const { pc, tile } = peer;
  const video = tile.querySelector("video");
  const at = connectStage({
    local: !!pc.localDescription,
    remote: !!pc.remoteDescription,
    ice: pc.iceConnectionState,
    conn: pc.connectionState,
    playing: tile.classList.contains("live-video") || (video.readyState >= 2 && !video.paused),
  });
  const list = tile.querySelector(".steps");
  if (list.children.length !== CONNECT_STEPS.length) {
    list.replaceChildren(...CONNECT_STEPS.map(({ title }) => Object.assign(el("li"), { title })));
  }
  [...list.children].forEach((li, i) => {
    const step = CONNECT_STEPS[i];
    li.textContent = i === 1 && peer.found ? `${step.label} (${peer.found} found)` : step.label;
    li.className = i < at ? "done" : i === at ? "now" : "";
    if (i === at) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
}

function showPath(button, peer) {
  const row = peer.row ?? {};
  const path = pathInfo(row);
  if (!path) return;
  const via = path.transport ? `Packets travel over ${path.transport.toUpperCase()}. ` : "";
  const entry = {
    title: path.title,
    body: path.body,
    source: "candidate-pair, local-candidate and remote-candidate candidateType",
  };
  explain(button, entry, {
    hops: path.hops,
    extra: `${via}${securityLine(row)}`,
    now: `${row.localType ?? "?"} to ${row.remoteType ?? "?"}`,
  });
}

function updatePath(peer) {
  const button = peer.tile.querySelector(".path");
  const path = pathInfo(peer.row);
  button.hidden = !path;
  if (!path) return;
  button.textContent = path.badge;
  button.dataset.kind = path.kind;
  button.setAttribute("aria-label", `Connection path: ${path.title}. What does this mean?`);
}

const FEED_MAX = 4;
const FEED_MS = 15_000;

function feed(text) {
  const list = $("feed");
  const now = new Date();
  const item = el("li");
  item.append(el("time", "", now.toTimeString().slice(0, 8)), el("span", "", text));
  list.append(item);
  while (list.children.length > FEED_MAX) list.firstElementChild.remove();
  setTimeout(() => item.remove(), FEED_MS);
}

function setPressed(id, on) {
  $(id).classList.toggle("off", !on);
  $(id).setAttribute("aria-pressed", String(on));
  if (!localTile) return;
  if (id === "mic") localTile.classList.toggle("mic-off", !on);
  if (id === "cam") localTile.classList.toggle("live-video", on);
}

function updateWaiting() {
  const waiting = $("grid").querySelector(".waiting");
  if (peers.size || $("call").hidden) return waiting?.remove();
  if (waiting) return;
  const node = $("waiting-template").content.firstElementChild.cloneNode(true);
  node.querySelector(".invite").onclick = copyLink;
  const fact = node.querySelector(".fact");
  let i = Math.floor(Math.random() * FACTS.length);
  const show = () => (fact.textContent = FACTS[i++ % FACTS.length]);
  show();
  const timer = setInterval(() => (node.isConnected ? show() : clearInterval(timer)), FACT_MS);
  $("grid").append(node);
}

const FACT_MS = 9000;

function layout() {
  const grid = $("grid");
  const n = grid.querySelectorAll(":scope > .tile").length;
  if (!n) return;
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.columnGap) || 0;
  const W = grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const H = grid.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  let best = 0;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    best = Math.max(best, Math.min((W - gap * (cols - 1)) / cols, (((H - gap * (rows - 1)) / rows) * 16) / 9));
  }
  const tileW = Math.floor(Math.max(best, 140));
  grid.style.setProperty("--tile-w", `${tileW}px`);
  // Tiles are 16:9, so under 320 wide means under 180 tall: too short for the connection steps.
  grid.classList.toggle("small-tiles", tileW < 320);
}

let clockTimer = null;
function startClock() {
  const t0 = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - t0) / 1000);
    const hh = Math.floor(s / 3600);
    const mmss = `${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    $("clock").textContent = hh ? `${hh}:${mmss}` : mmss;
  };
  tick();
  clearInterval(clockTimer);
  clockTimer = setInterval(tick, 1000);
  $("clock").hidden = false;
}

let showStats = true;
const flow = createFlow($("packets"));

function togglePackets(on) {
  const shown = flow.toggle(on);
  try {
    localStorage.setItem("rtpscope.packets", shown ? "on" : "off");
  } catch {}
  if (on === undefined) toast(shown ? "Packet flow on" : "Packet flow off");
}

function onStats(id, tile, row) {
  const hud = tile.querySelector(".hud");
  hud.hidden = !showStats;
  const verdict = renderHud(hud, row);
  const peer = peers.get(id);
  if (peer) {
    peer.row = row;
    updatePath(peer);
    flow.update(id, tile, row);
    const told = narrate(peer.story, row, verdict, peer.name);
    peer.story = told.state;
    told.events.forEach(feed);
  }
  send({ type: "stats", peer: id, row });
}

function addTile(name, stream, { local = false, pattern = false, initial = name } = {}) {
  const tile = $("tile-template").content.firstElementChild.cloneNode(true);
  const video = tile.querySelector("video");
  tile.querySelector(".name").textContent = name;
  tile.querySelector(".initial").textContent = [...initial.trim()][0]?.toUpperCase() ?? "?";
  tile.classList.toggle("local", local);
  tile.classList.toggle("pattern", pattern);
  if (local) {
    video.muted = true;
    tile.querySelector(".dot").className = "dot connected";
  } else {
    video.addEventListener("playing", () => tile.classList.add("live-video"));
  }
  tile.querySelector(".tap-play").onclick = playAll;
  const waiting = $("grid").querySelector(".waiting");
  $("grid").insertBefore(tile, waiting);
  if (stream) attach(tile, stream);
  return tile;
}

// iOS Safari can leave a <video> black unless play() is called after srcObject is set, and it
// refuses unmuted playback without a tap. Attach once per stream, then ask for a tap if refused.
function attach(tile, stream) {
  const video = tile.querySelector("video");
  if (stream && video.srcObject !== stream) video.srcObject = stream;
  play(tile);
}

function play(tile) {
  const video = tile.querySelector("video");
  if (!video.srcObject) return;
  video.play().then(
    () => tile.classList.remove("needs-tap"),
    (err) => {
      if (err.name === "NotAllowedError") tile.classList.add("needs-tap");
    },
  );
}

function playAll() {
  document.querySelectorAll("#grid > .tile:not(.waiting)").forEach(play);
}

function showCall(room) {
  const query = `?room=${encodeURIComponent(room)}&strategy=${strategy}${RELAY_ONLY ? "&relay=1" : ""}`;
  history.replaceState(null, "", query);
  $("lobby").hidden = true;
  $("call").hidden = false;
  $("room-pill").textContent = `${room}${RELAY_ONLY ? " · relay only" : ""}`;
  $("room-pill").title = `room ${room}`;
  $("room-pill").hidden = false;
  $("call-title").textContent = `Call in room ${room}`;
  document.title = `${room} · rtpscope call`;
  setBusy(false);
  startClock();
  updateWaiting();
  layout();
}

const CONN_LABEL = { connecting: "connecting", open: "connected", closed: "disconnected" };

function setConn(state) {
  $("conn").className = `dot ${state}`;
  $("conn").title = `server: ${state || "offline"}`;
  $("conn-label").textContent = CONN_LABEL[state] ?? "offline";
  // A working server connection is the normal state, so only show the others.
  $("conn").parentElement.hidden = !state || state === "open";
}

let joining = false;

function setBusy(busy) {
  joining = busy;
  $("join-form").querySelector("button[type=submit]").disabled = busy;
  $("join-form").setAttribute("aria-busy", String(busy));
  $("join-form").querySelector(".label").textContent = busy ? "Joining..." : "Join call";
}

function showJoinError(reason) {
  $("join-error").textContent = reason;
  $("join-error").hidden = false;
}

let toastTimer = null;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3000);
}

function toggle(kind, button) {
  const tracks = localStream?.getTracks().filter((t) => t.kind === kind) ?? [];
  if (!tracks.length) return toast(`No ${kind === "audio" ? "mic" : "camera"} found`);
  const enabled = !tracks[0].enabled;
  tracks.forEach((t) => (t.enabled = enabled));
  setPressed(button.id, enabled);
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(location.href);
    toast("Invite link copied");
  } catch {
    toast(location.href);
  }
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("rtpscope.theme", theme);
  } catch {}
}

function currentTheme() {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return document.documentElement.dataset.theme ?? (dark ? "dark" : "light");
}

const ROOM_NAMES = [
  "lovelace",
  "babbage",
  "turing",
  "hopper",
  "shannon",
  "nyquist",
  "vonneumann",
  "dijkstra",
  "knuth",
  "hoare",
  "wirth",
  "backus",
  "mccarthy",
  "liskov",
  "lamport",
  "hamilton",
  "allen",
  "ritchie",
  "thompson",
  "kernighan",
  "cerf",
  "kahn",
  "postel",
  "metcalfe",
  "jacobson",
  "baran",
  "perlman",
  "schulzrinne",
  "engelbart",
  "sutherland",
  "kay",
  "goldberg",
  "conway",
  "borg",
  "diffie",
  "hellman",
  "rivest",
  "shamir",
  "berners-lee",
  "torvalds",
];
const pick = () => ROOM_NAMES[Math.floor(Math.random() * ROOM_NAMES.length)];

const MEETINGS_INTERVAL_MS = 3000;

function since(started) {
  const mins = Math.floor((Date.now() / 1000 - started) / 60);
  if (!started || mins < 1) return "just started";
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function meetingRow(meeting) {
  const full = meeting.max != null && meeting.peers.length >= meeting.max;
  const row = el("li", `meeting${full ? " full" : ""}`);
  row.title = meeting.peers.join(", ");
  const info = el("div", "info");
  const who = el("div", "who");
  const count = meeting.max == null ? `${meeting.peers.length}` : `${meeting.peers.length}/${meeting.max}`;
  who.append(el("span", "count", `${count} · ${since(meeting.started)}`), ` · ${meeting.peers.join(", ")}`);
  info.append(el("div", "room", meeting.room), who);
  const button = el("button", full ? "" : "primary", full ? "Full" : "Join");
  button.disabled = full;
  button.onclick = () => pickMeeting(meeting.room);
  row.append(info, button);
  return row;
}

async function refreshMeetings() {
  if ($("lobby").hidden) return;
  let meetings;
  try {
    const res = await fetch("/rooms", { cache: "no-store" });
    if (!res.ok) return;
    meetings = await res.json();
  } catch {
    return;
  }
  $("meetings").replaceChildren(...meetings.map(meetingRow));
  $("meeting-count").textContent = meetings.length;
  $("no-meetings").hidden = meetings.length > 0;
}

function pickMeeting(room) {
  $("room").value = room;
  if ($("name").value.trim()) {
    $("join-form").requestSubmit();
  } else {
    $("name").focus();
    toast(`Enter your name to join ${room}`);
  }
}

function onKey(event) {
  const t = event.target;
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  if (t.closest?.("input, select, textarea, [contenteditable]")) return;
  const key = event.key.toLowerCase();
  if (key === "t") return setTheme(currentTheme() === "dark" ? "light" : "dark");
  if (key === "p" && !$("call").hidden) return togglePackets();
  if ($("call").hidden) return;
  const target = { m: "mic", v: "cam", s: "stats", c: "copy", l: "leave", "?": "help" }[key];
  if (!target) return;
  event.preventDefault();
  $(target).click();
}

$("room").value = params.get("room") ?? "";
try {
  $("name").value = localStorage.getItem("rtpscope.name") ?? "";
} catch {}
$("strategy").value = strategy;
$("strategy").onchange = () => (strategy = $("strategy").value);
if (params.has("name")) $("name").value = params.get("name");
if (params.has("pattern")) $("pattern").checked = true;
if (!$("room").value) $("room").placeholder = `${pick()}-${Math.floor(Math.random() * 90 + 10)}`;
$("room-random").onclick = () => {
  $("room").value = `${pick()}-${Math.floor(Math.random() * 90 + 10)}`;
  $("name").value ? $("join-form").querySelector("button[type=submit]").focus() : $("name").focus();
};
$("theme").onclick = () => setTheme(currentTheme() === "dark" ? "light" : "dark");
$("help").onclick = () => ($("shortcuts").open ? $("shortcuts").close() : $("shortcuts").showModal());
document.addEventListener("keydown", onKey);
new ResizeObserver(layout).observe($("grid"));
// WebKit blanks video while the page is hidden and doesn't always resume it.
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && playAll());
addEventListener("pageshow", playAll);
new MutationObserver(layout).observe($("grid"), { childList: true });

$("join-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (joining || ws) return;
  $("join-error").hidden = true;
  const room = $("room").value.trim();
  const name = $("name").value.trim();
  try {
    localStorage.setItem("rtpscope.name", name);
  } catch {}
  setBusy(true);
  try {
    await join(room, name, $("pattern").checked);
  } catch (err) {
    showJoinError(`Could not join: ${err.message ?? err}`);
    leave();
  }
});

$("stats").onclick = (e) => {
  showStats = !showStats;
  e.currentTarget.classList.toggle("off", !showStats);
  e.currentTarget.setAttribute("aria-pressed", String(showStats));
  for (const hud of document.querySelectorAll(".tile .hud")) hud.hidden = !showStats || !hud.textContent;
  $("feed").hidden = !showStats;
  if (!showStats) closeExplain();
};
$("mic").onclick = (e) => toggle("audio", e.currentTarget);
$("cam").onclick = (e) => toggle("video", e.currentTarget);
$("copy").onclick = copyLink;
$("leave").onclick = () => leave();
window.addEventListener("beforeunload", () => leave());

$("how-steps").replaceChildren(
  ...HOW_STEPS.map(({ title, body }) => {
    const li = el("li");
    li.append(el("h3", "", title), el("p", "", body));
    return li;
  }),
);
try {
  $("how").open = localStorage.getItem("rtpscope.how") === "open";
} catch {}
$("how").addEventListener("toggle", () => {
  try {
    localStorage.setItem("rtpscope.how", $("how").open ? "open" : "closed");
  } catch {}
});

try {
  if (localStorage.getItem("rtpscope.packets") === "off") togglePackets(false);
} catch {}

refreshMeetings();
setInterval(refreshMeetings, MEETINGS_INTERVAL_MS);
if (params.has("autojoin")) $("join-form").requestSubmit();
