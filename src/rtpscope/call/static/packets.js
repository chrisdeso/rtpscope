export const PER_DOT = { video: 4, audio: 5 };
export const MAX_DOTS = 420;
const BASE_MS = 900;
const LOSS_DRIFT = 26;
const CHANNEL = 14;
const SPREAD = 3;

const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

export function packetRates(prev, row) {
  const dt = prev && row ? (num(row.t) - num(prev.t)) / 1000 : 0;
  if (!(dt > 0)) return null;
  const d = (k) => {
    const a = num(row[k]);
    const b = num(prev[k]);
    return a != null && b != null && a >= b ? (a - b) / dt : 0;
  };
  const retx = d("retxSent");
  return {
    outVideo: Math.max(d("videoSent") - retx, 0),
    outAudio: d("audioSent"),
    retx,
    inVideo: d("videoPackets"),
    inAudio: d("audioPackets"),
    lost: d("videoLost") + d("audioLost"),
  };
}

export const STREAMS = [
  { key: "outVideo", per: "video", out: true, color: "out", size: 2.6 },
  { key: "outAudio", per: "audio", out: true, color: "out", size: 1.6 },
  { key: "retx", per: "video", out: true, color: "retx", size: 3 },
  { key: "inVideo", per: "video", out: false, color: "in", size: 2.6 },
  { key: "inAudio", per: "audio", out: false, color: "in", size: 1.6 },
  { key: "lost", per: "video", out: false, color: "lost", size: 3, lost: true },
];

export function spawnCount(budget, rate, per, seconds, crowd = 1) {
  const total = budget + (rate / (per * Math.max(crowd, 1))) * seconds;
  const whole = Math.floor(total);
  return { count: whole, budget: total - whole };
}

export function travelMs(rttMs, jitterMs, rand = Math.random) {
  const base = BASE_MS + (num(rttMs) ?? 0) * 2;
  const wobble = (num(jitterMs) ?? 0) * 6 * (rand() * 2 - 1);
  return Math.min(Math.max(base + wobble, 500), 3200);
}

export function route(me, them, out, { top, bottom, gutter }) {
  if (out) {
    const a = me.left - gutter;
    const b = them.left - gutter;
    return [
      { x: me.left, y: me.cy },
      { x: a, y: me.cy },
      { x: a, y: top },
      { x: b, y: top },
      { x: b, y: them.cy },
      { x: them.left, y: them.cy },
    ];
  }
  const a = them.right + gutter;
  const b = me.right + gutter;
  return [
    { x: them.right, y: them.cy },
    { x: a, y: them.cy },
    { x: a, y: bottom },
    { x: b, y: bottom },
    { x: b, y: me.cy },
    { x: me.right, y: me.cy },
  ];
}

export function along(points, t) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  let left = Math.min(Math.max(t, 0), 1) * lengths.reduce((sum, l) => sum + l, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const k = lengths[i] ? Math.min(left / lengths[i], 1) : 1;
      const a = points[i];
      const b = points[i + 1];
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
    }
    left -= lengths[i];
  }
  return { ...points[0] };
}

function box(el, origin) {
  const r = el.getBoundingClientRect();
  const left = r.left - origin.left;
  const top = r.top - origin.top;
  return { left, top, right: left + r.width, bottom: top + r.height, cy: top + r.height / 2 };
}

export function createFlow(canvas) {
  const ctx = canvas.getContext("2d");
  const lanes = new Map();
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let local = null;
  let dots = [];
  let raf = 0;
  let last = 0;
  let enabled = true;
  let colors = {};

  const readColors = () => {
    const css = getComputedStyle(canvas);
    const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    colors = {
      out: v("--pk-out", "#1d8657"),
      in: v("--pk-in", "#3f7fd8"),
      retx: v("--warn", "#8f5a0a"),
      lost: v("--bad", "#b8302a"),
    };
  };

  const resize = () => {
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  new ResizeObserver(resize).observe(canvas);
  still.addEventListener("change", () => kick());

  const running = () => enabled && !still.matches && local && lanes.size > 0;
  const kick = () => {
    if (!raf && running()) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  };

  function spawn(lane, now, seconds) {
    const crowd = lanes.size / 3;
    for (const s of STREAMS) {
      const rate = lane.rates?.[s.key] ?? 0;
      const { count, budget } = spawnCount(lane.budget[s.key] ?? 0, rate, PER_DOT[s.per], seconds, crowd);
      lane.budget[s.key] = budget;
      for (let i = 0; i < count && dots.length < MAX_DOTS; i++) {
        dots.push({
          lane,
          s,
          born: now - Math.random() * seconds * 1000,
          ms: travelMs(lane.rttMs, lane.jitterMs),
          spread: (Math.random() * 2 - 1) * SPREAD,
          dieAt: s.lost ? 0.3 + Math.random() * 0.45 : 2,
        });
      }
    }
  }

  function frame(now) {
    raf = 0;
    if (!running()) {
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
      dots = [];
      return;
    }
    const seconds = Math.min((now - last) / 1000, 0.1);
    last = now;
    const origin = canvas.getBoundingClientRect();
    const grid = local.parentElement;
    const boxes = [...grid.querySelectorAll(":scope > .tile")].map((el) => box(el, origin));
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 12;
    const bounds = {
      top: Math.min(...boxes.map((b) => b.top)) - CHANNEL,
      bottom: Math.max(...boxes.map((b) => b.bottom)) + CHANNEL,
      gutter: gap / 2 - 3,
    };
    const me = box(local, origin);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    ctx.lineWidth = 1;
    ctx.lineJoin = "round";
    for (const lane of lanes.values()) {
      if (!lane.tile.isConnected) continue;
      const them = box(lane.tile, origin);
      lane.paths = { out: route(me, them, true, bounds), in: route(me, them, false, bounds) };
      for (const [dir, color] of [["out", "out"], ["in", "in"]]) {
        ctx.globalAlpha = 0.14;
        ctx.strokeStyle = colors[color];
        ctx.beginPath();
        lane.paths[dir].forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
      }
      spawn(lane, now, seconds);
    }

    const keep = [];
    for (const d of dots) {
      const path = d.lane.paths?.[d.s.out ? "out" : "in"];
      if (!path || !d.lane.tile.isConnected) continue;
      const t = (now - d.born) / d.ms;
      if (t >= 1) continue;
      let p = along(path, Math.min(t, d.dieAt));
      p = { x: p.x + d.spread, y: p.y + d.spread };
      let alpha = 0.9;
      if (t > d.dieAt) {
        const fall = (t - d.dieAt) / (1 - d.dieAt);
        p = { x: p.x, y: p.y + fall * LOSS_DRIFT * (d.s.out ? -1 : 1) };
        alpha = 0.9 * (1 - fall);
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colors[d.s.color];
      ctx.beginPath();
      ctx.arc(p.x, p.y, d.s.size, 0, Math.PI * 2);
      ctx.fill();
      keep.push(d);
    }
    ctx.globalAlpha = 1;
    dots = keep;
    raf = requestAnimationFrame(frame);
  }

  return {
    setLocal(tile) {
      local = tile;
      readColors();
      kick();
    },
    update(id, tile, row) {
      const lane = lanes.get(id) ?? { id, tile, budget: {}, prev: null };
      lane.tile = tile;
      lane.rates = packetRates(lane.prev, row) ?? lane.rates;
      lane.prev = row;
      lane.rttMs = row.rttMs;
      lane.jitterMs = row.jitterMs;
      lanes.set(id, lane);
      readColors();
      kick();
    },
    remove(id) {
      lanes.delete(id);
      dots = dots.filter((d) => lanes.has(d.lane.id));
    },
    clear() {
      lanes.clear();
      dots = [];
      local = null;
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    },
    toggle(on = !enabled) {
      enabled = on;
      canvas.hidden = !on;
      kick();
      return enabled;
    },
  };
}
