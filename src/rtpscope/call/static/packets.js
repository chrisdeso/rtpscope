export const PER_DOT = { video: 4, audio: 5 };
export const MAX_DOTS = 420;
const BASE_MS = 900;
const LOSS_DRIFT = 70;
const CLEAR = 26;
const SPREAD = 18;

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

export function curve(a, b, bend, t) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx + (-dy / len) * bend;
  const cy = my + (dx / len) * bend;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y };
}

function center(el, origin) {
  const r = el.getBoundingClientRect();
  return { x: r.left - origin.left + r.width / 2, y: r.top - origin.top + r.height / 2, h: r.height, w: r.width };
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
      retx: v("--warn", "#a86a12"),
      lost: v("--bad", "#c4352c"),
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
    const me = center(local, origin);
    for (const lane of lanes.values()) {
      if (!lane.tile.isConnected) continue;
      lane.at = center(lane.tile, origin);
      spawn(lane, now, seconds);
    }

    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    const keep = [];
    for (const d of dots) {
      const them = d.lane.at;
      if (!them || !d.lane.tile.isConnected) continue;
      const t = (now - d.born) / d.ms;
      if (t >= 1) continue;
      const vertical = Math.abs(them.y - me.y) > Math.abs(them.x - me.x);
      const side = vertical ? Math.max(me.w, them.w) : Math.max(me.h, them.h);
      const reach = side + CLEAR * 2 + Math.hypot(them.x - me.x, them.y - me.y) * 0.12;
      const [a, b] = d.s.out ? [me, them] : [them, me];
      let p = curve(a, b, -(reach + d.spread), Math.min(t, d.dieAt));
      let alpha = 0.85;
      if (t > d.dieAt) {
        const fall = (t - d.dieAt) / (1 - d.dieAt);
        p = { x: p.x, y: p.y + fall * LOSS_DRIFT };
        alpha = 0.85 * (1 - fall);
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
