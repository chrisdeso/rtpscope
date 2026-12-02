export const BAR_COLORS = ["#c0c0c0", "#c0c000", "#00c0c0", "#00c000", "#c000c0", "#c00000", "#0000c0"];
export const BAR_FRACTION = 0.75;
const MARKERS_BOTTOM = 0.3;
const PROBE_W = 320;
const PROBE_H = 180;

export function drawBars(ctx, w, h) {
  BAR_COLORS.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect((i * w) / 7, 0, w / 7 + 1, h * BAR_FRACTION);
  });
}

export function psnr(a, b) {
  if (a.length !== b.length) throw new Error("psnr: size mismatch");
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a[i + c] - b[i + c];
      sum += d * d;
    }
    n += 3;
  }
  const mse = sum / n;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

export function makeProbe(video) {
  const make = () => Object.assign(document.createElement("canvas"), { width: PROBE_W, height: PROBE_H });
  const top = Math.ceil(PROBE_H * MARKERS_BOTTOM) + 2;
  const barH = Math.floor(PROBE_H * BAR_FRACTION) - 2 - top;
  const full = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
  drawBars(full.getContext("2d"), 1280, 720);
  const ref = make().getContext("2d", { willReadFrequently: true });
  ref.drawImage(full, 0, 0, PROBE_W, PROBE_H);
  const refPixels = ref.getImageData(0, top, PROBE_W, barH).data;
  const live = make().getContext("2d", { willReadFrequently: true });
  return () => {
    if (!video.videoWidth || video.readyState < 2) return null;
    live.drawImage(video, 0, 0, PROBE_W, PROBE_H);
    const value = psnr(live.getImageData(0, top, PROBE_W, barH).data, refPixels);
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : 99;
  };
}
