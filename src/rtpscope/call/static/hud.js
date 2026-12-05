import { LADDER, STRATEGIES } from "./adapt.js";
import { explain } from "./explain.js";
import { GLOSSARY } from "./learn.js";

const fmt = (v, digits = 0) => (v == null || v === "" || Number.isNaN(Number(v)) ? "-" : Number(v).toFixed(digits));
const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

export function hudText(row) {
  return [
    `${row.strategy} send ${row.rungName} ${fmt(row.sendBitrate != null ? row.sendBitrate / 1000 : null)} kb/s ${fmt(row.sendFps)} fps`,
    `  ${row.reason}`,
    `recv ${fmt(row.recvHeight)}p ${fmt(row.recvFps)} fps  ~${fmt(row.latencyMs)} ms  ${fmt(row.psnr, 1)} dB`,
    `loss ${fmt(row.loss != null ? row.loss * 100 : null, 1)}%  jitter ${fmt(row.jitterMs)} ms  ` +
      `buf ${fmt(row.jitterBufferMs)} ms  a/v ${fmt(row.avSyncMs)} ms`,
  ].join("\n");
}

export const LIMITS = {
  lossPct: [1, 5],
  jitterMs: [30, 60],
  latencyMs: [150, 300],
  rttMs: [300, 600],
  bufferMs: [100, 200],
  dropped: [0, 4],
  avSyncMs: [45, 125],
  psnr: [33, 28],
  fpsRatio: [0.7, 0.4],
};
export const PSNR_MIN = 15;
export const WARMUP_TICKS = 6;
export const FULL_HEIGHT = 720;

export const KINDS = {
  ok: { label: "Healthy", path: "" },
  wire: { label: "Network", path: "wire" },
  pixel: { label: "Render", path: "pixel" },
  sender: { label: "Sender-limited", path: "sender" },
  adapt: { label: "Adapting", path: "ladder" },
  idle: { label: "Waiting", path: "" },
};
const TONES = ["ok", "warn", "bad"];

export function grade(key, value, base = {}) {
  let v = num(value);
  if (v == null) return "";
  if (key === "fps") {
    if (!(base.fps >= 5) || !(base.ticks >= WARMUP_TICKS)) return "ok";
    const [w, b] = LIMITS.fpsRatio;
    return v < b * base.fps ? "bad" : v < w * base.fps ? "warn" : "ok";
  }
  if (key === "psnr") {
    if (v < PSNR_MIN) return "";
    const [w, b] = LIMITS.psnr;
    return v < b ? "bad" : v < w ? "warn" : "ok";
  }
  if (!LIMITS[key]) return "";
  if (key === "avSyncMs") v = Math.abs(v);
  const [w, b] = LIMITS[key];
  return v > b ? "bad" : v > w ? "warn" : "ok";
}

export function updateBase(base = {}, row = {}) {
  const fps = num(row.recvFps) ?? num(row.decodeFps);
  const height = num(row.recvHeight);
  return {
    ticks: (base.ticks ?? 0) + 1,
    fps: Math.max(base.fps ?? 0, Math.min(fps ?? 0, 30)),
    height: Math.max(base.height ?? 0, height ?? 0),
  };
}

const kbps = (v) => (num(v) != null ? v / 1000 : null);
const pct = (v) => (num(v) != null ? v * 100 : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const worst = (tones) => TONES[Math.max(...tones.map((t) => TONES.indexOf(t)))];

export function diagnose(row = {}, base = {}) {
  const found = [];
  const add = (kind, tone, culprit, why, dir = "in") => found.push({ kind, tone, culprit, why, dir });
  const g = (key, v) => grade(key, v, base);
  const warm = base.ticks >= WARMUP_TICKS;

  const loss = num(row.recvLossPct);
  const jitter = num(row.jitterMs);
  const latency = num(row.latencyMs);
  const freezes = Math.max(num(row.freezes) ?? 0, 0);
  const dropped = Math.max(num(row.dropped) ?? 0, 0);
  const fps = num(row.recvFps) ?? num(row.decodeFps);
  const height = num(row.recvHeight);
  const psnr = num(row.psnr) != null && row.psnr >= PSNR_MIN ? num(row.psnr) : null;
  const outLoss = num(row.loss) != null ? row.loss * 100 : null;
  const reason = String(row.reason ?? "");
  const lossy = g("lossPct", loss) === "warn" || g("lossPct", loss) === "bad";
  const smaller = warm && base.height > 0 && height != null && height < base.height;
  const bad = (key, v) => ["warn", "bad"].includes(g(key, v));

  if (lossy) {
    const froze = freezes ? ` + ${plural(freezes, "freeze")}` : "";
    add(
      "wire",
      freezes ? "bad" : g("lossPct", loss),
      `loss ${loss.toFixed(1)}%${froze}`,
      `${loss.toFixed(1)}% of their video packets never arrived`,
    );
  }
  if (bad("jitterMs", jitter))
    add("wire", g("jitterMs", jitter), `jitter ${Math.round(jitter)} ms`, "their packets arrive unevenly");
  if (bad("latencyMs", latency))
    add(
      "wire",
      g("latencyMs", latency),
      `delay ~${Math.round(latency)} ms`,
      "one-way delay estimate: rtt/2 + jitter buffer",
    );

  if (freezes && !lossy)
    add("pixel", "bad", plural(freezes, "freeze"), "video froze with no packet loss: the decode/render side");
  if (dropped && !lossy)
    add(
      "pixel",
      g("dropped", dropped),
      `dropped ${plural(dropped, "frame")}`,
      "frames arrived but were dropped before display",
    );
  if (bad("psnr", psnr) && !lossy && !smaller && warm && height >= FULL_HEIGHT)
    add(
      "pixel",
      g("psnr", psnr),
      `quality ${psnr.toFixed(1)} dB`,
      "PSNR-lite on the test pattern fell at full resolution",
    );

  if (bad("lossPct", outLoss))
    add(
      "wire",
      g("lossPct", outLoss),
      `loss ${outLoss.toFixed(1)}%`,
      `they lost ${outLoss.toFixed(1)}% of your video (RTCP)`,
      "out",
    );
  if (row.limitation === "cpu")
    add("sender", "warn", "your encoder CPU", "your encoder is CPU-limited (qualityLimitationReason=cpu)", "out");
  const stepped = /bandwidth|loss|delay/.test(reason);
  if (stepped)
    add(
      "adapt",
      reason.includes("lowest") ? "bad" : "warn",
      `${reason} · ${row.rungName}`,
      `your ${row.strategy} ladder stepped down`,
      "out",
    );
  else if (row.limitation === "bandwidth")
    add(
      "adapt",
      "warn",
      `bandwidth · ${fmt(row.sendHeight)}p`,
      "the browser lowered your send quality (qualityLimitationReason=bandwidth)",
      "out",
    );

  if (bad("fps", fps) && !lossy && !dropped) {
    if (fps <= 2)
      add("sender", "warn", "camera off or paused", "they send almost no frames and the network looks fine");
    else
      add(
        "sender",
        g("fps", fps),
        `fps ${Math.round(fps)} of ${Math.round(base.fps)}`,
        "they send fewer frames while the network and your decoder look fine",
      );
  }
  if (smaller) add("adapt", "warn", `they send ${height}p`, `down from ${base.height}p, their side stepped down`);
  if (num(row.rung) > 0 && !stepped)
    add("adapt", "warn", `${reason} · ${row.rungName}`, `your ${row.strategy} ladder is below the top rung`, "out");

  if (found.length) return { ...found[0], ...KINDS[found[0].kind], tone: worst(found.map((f) => f.tone)), found };
  const idle = fps == null && height == null && num(row.sendBitrate) == null;
  if (idle) return { kind: "idle", tone: "idle", culprit: "no media yet", why: "", dir: "in", ...KINDS.idle, found };
  const culprit = height != null ? `${height}p · ${fmt(fps)} fps` : "all clear";
  return { kind: "ok", tone: "ok", culprit, why: "wire and pixel paths look clean", dir: "in", ...KINDS.ok, found };
}

const HISTORY = 60;
const METRICS = [
  {
    key: "recvKbps", label: "video", get: (r) => (num(r.recvBitrate) != null ? r.recvBitrate / 1000 : null), floor: 300,
    show: (v) => (v >= 1000 ? [(v / 1000).toFixed(2), "Mb/s"] : [v.toFixed(0), "kb/s"]),
  },
  { key: "fps", label: "fps", unit: "", get: (r) => num(r.recvFps) ?? num(r.decodeFps), floor: 30 },
  { key: "lossPct", label: "loss", unit: "%", digits: 1, get: (r) => num(r.recvLossPct), floor: 5 },
  { key: "jitterMs", label: "jitter", unit: "ms", get: (r) => num(r.jitterMs), floor: 60 },
  { key: "latencyMs", label: "delay", unit: "ms", get: (r) => num(r.latencyMs), floor: 300, more: true },
  {
    key: "psnr",
    label: "quality",
    unit: "dB",
    digits: 1,
    get: (r) => (num(r.psnr) >= PSNR_MIN ? num(r.psnr) : null),
    floor: 45,
    more: true,
  },
];

const DETAILS = [
  ["From them", [
    ["resolution", (r) => (r.recvHeight != null ? `${r.recvHeight}p` : "-")],
    ["rtt", (r) => `${fmt(r.rttMs)} ms`, (r, b) => grade("rttMs", r.rttMs, b), "rttMs"],
    [
      "jitter buffer",
      (r) => `${fmt(r.jitterBufferMs)} ms`,
      (r, b) => grade("bufferMs", r.jitterBufferMs, b),
      "bufferMs",
    ],
    ["freezes / dropped, total", (r) => `${fmt(r.freezeCount)} / ${fmt(r.framesDropped)}`, null, "freezes"],
    ["a/v offset", (r) => `${fmt(r.avSyncMs)} ms`, (r, b) => grade("avSyncMs", r.avSyncMs, b), "avSyncMs"],
    ["audio jitter / loss", (r) => `${fmt(r.audioJitterMs)} ms / ${fmt(r.audioLossPct, 1)}%`, null, "audio"],
    ["audio concealed", (r) => `${fmt(r.audioConcealedPct, 1)}%`, null, "audio"],
  ]],
  ["From you", [
    ["ladder", (r) => `${r.strategy ?? "-"} · ${r.rungName ?? "-"} · ${r.reason ?? "-"}`, null, "ladder"],
    [
      "sending",
      (r) => `${fmt(kbps(r.sendBitrate))} kb/s · ${fmt(r.sendHeight)}p · ${fmt(r.sendFps)} fps`,
    ],
    ["bandwidth estimate", (r) => `${fmt(kbps(r.estimate))} kb/s`, null, "estimate"],
    ["limited by", (r) => r.limitation || "-", null, "limitation"],
    ["loss (their report)", (r) => `${fmt(pct(r.loss), 1)}%`, (r, b) => grade("lossPct", pct(r.loss), b), "outLoss"],
  ]],
];

export function sparkPath(values, { width = 60, height = 16, floor = 0 } = {}) {
  const top = Math.max(floor, ...values.filter((v) => v != null)) || 1;
  const step = width / Math.max(HISTORY - 1, 1);
  const x0 = width - step * (values.length - 1);
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) return void (pen = false);
    const y = height - 1 - (Math.min(v, top) / top) * (height - 2);
    d += `${pen ? "L" : "M"}${(x0 + i * step).toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

const SVG = "http://www.w3.org/2000/svg";
const panels = new WeakMap();

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function hint(tag, className, text, key) {
  const el = node(tag, className, text);
  if (tag === "button") el.type = "button";
  if (key) {
    el.dataset.explain = key;
    el.setAttribute("aria-expanded", "false");
    el.title = "What is this?";
  }
  return el;
}

const spaced = (el) => (el ? [...el.childNodes].map((n) => n.textContent).join(" ").trim() : null);

function onExplain(e) {
  const b = e.target.closest("[data-explain]");
  if (!b) return;
  const now =
    spaced(b.closest(".st-cell")?.querySelector(".st-value")) ??
    b.closest("dt")?.nextElementSibling?.textContent ??
    b.dataset.now ??
    "";
  explain(b, GLOSSARY[b.dataset.explain], { now });
}

function build(el) {
  el.classList.add("st");
  el.replaceChildren();
  const head = node("div", "st-head");
  const verdict = node("div", "st-verdict");
  const kind = node("b", "st-kind");
  const path = hint("button", "st-path", "", "wire");
  verdict.append(node("span", "st-dot"), kind, path);
  const ladder = hint("button", "st-ladder", null, "ladder");
  const strat = node("span", "st-strat");
  const bars = node("span", "st-bars");
  bars.append(...LADDER.map(() => node("i")));
  const rung = node("span", "st-rung");
  ladder.append(strat, bars, rung);
  head.append(verdict, ladder);

  const culprit = node("div", "st-culprit");
  const dir = node("span", "st-dir");
  const culpritText = node("span");
  culprit.append(culpritText, dir);

  const cells = METRICS.map((m) => {
    const cell = node("div", `st-cell${m.more ? " st-extra" : ""}`);
    const value = node("span", "st-value");
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 60 16");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("st-spark");
    const line = document.createElementNS(SVG, "path");
    svg.append(line);
    cell.append(hint("button", "st-label", m.label, m.key), value, svg);
    return { m, cell, value, line };
  });
  const metrics = node("div", "st-metrics");
  metrics.append(...cells.map((c) => c.cell));

  const more = node("button", "st-more", "details");
  more.type = "button";
  more.setAttribute("aria-expanded", "false");
  const details = node("div", "st-details");
  details.hidden = true;
  const findings = node("ul", "st-findings");
  const rows = DETAILS.map(([title, items]) => {
    const dl = node("dl");
    const cellsOut = items.map(([label, value, tone, key]) => {
      const dd = node("dd");
      const dt = node("dt");
      dt.append(key ? hint("button", "st-term", label, key) : label);
      dl.append(dt, dd);
      return { dd, value, tone };
    });
    details.append(node("h4", "", title), dl);
    return cellsOut;
  }).flat();
  details.prepend(findings);

  const state = { base: {}, history: Object.fromEntries(METRICS.map((m) => [m.key, []])), open: false };
  more.onclick = () => {
    state.open = !state.open;
    el.classList.toggle("open", state.open);
    details.hidden = !state.open;
    more.setAttribute("aria-expanded", String(state.open));
    more.textContent = state.open ? "less" : "details";
  };
  el.addEventListener("click", onExplain);
  el.append(head, culprit, metrics, more, details);
  const panel = {
    state,
    verdict,
    kind,
    path,
    strat,
    bars,
    rung,
    ladder,
    culprit,
    culpritText,
    dir,
    cells,
    findings,
    rows,
  };
  panels.set(el, panel);
  return panel;
}

export function renderHud(el, row) {
  const p = panels.get(el) ?? build(el);
  const { state } = p;
  state.base = updateBase(state.base, row);
  const v = diagnose(row, state.base);

  el.dataset.tone = v.tone;
  el.dataset.kind = v.kind;
  p.kind.textContent = v.label;
  p.path.textContent = v.path;
  p.path.hidden = !v.path;
  p.path.dataset.explain = v.kind;
  p.path.dataset.now = v.culprit;
  p.culpritText.textContent = v.culprit;
  p.dir.textContent = v.kind === "ok" || v.kind === "idle" ? "" : v.dir === "out" ? "your video" : "their video";
  p.culprit.title = v.why;
  el.setAttribute("aria-label", `${v.label}${v.path ? ` (${v.path})` : ""}: ${v.culprit}`);

  const r = num(row.rung);
  p.strat.textContent = row.strategy ?? "";
  p.rung.textContent = row.rungName ?? "";
  p.ladder.dataset.now = `${row.strategy}: ${STRATEGIES[row.strategy] ?? ""}${row.reason ? `, ${row.reason}` : ""}`;
  p.ladder.dataset.auto = String(r == null);
  [...p.bars.children].forEach((bar, i) => bar.classList.toggle("on", r != null && i < LADDER.length - r));

  for (const { m, value, line, cell } of p.cells) {
    const series = state.history[m.key];
    const x = m.get(row);
    series.push(x);
    if (series.length > HISTORY) series.shift();
    const tone = grade(m.key, x, state.base);
    cell.dataset.tone = tone;
    const [text, unit] = x == null ? ["-", ""] : m.show ? m.show(x) : [x.toFixed(m.digits ?? 0), m.unit];
    value.replaceChildren(text, unit ? node("small", "", unit) : "");
    line.setAttribute("d", sparkPath(series, { floor: m.floor }));
  }

  p.findings.replaceChildren(
    ...v.found.map((f) => {
      const li = node("li", "", `${KINDS[f.kind].label}: ${f.culprit} · ${f.why}`);
      li.dataset.tone = f.tone;
      return li;
    }),
  );
  p.findings.hidden = !v.found.length;
  for (const { dd, value, tone } of p.rows) {
    dd.textContent = value(row);
    dd.dataset.tone = tone ? tone(row, state.base) : "";
  }
  return v;
}
