// quality.js --> PSNR-lite: how close is the received video to what was sent?
//
// the test pattern's color bars never change, so every peer can redraw the exact original
// locally. once a second the receiver shrinks the incoming video to 320x180, cuts out the bar
// area below the barcode/flash markers, and compares it pixel by pixel to the redrawn bars.
// only meaningful when the sender uses the test pattern (camera video has no reference).

export const BAR_COLORS = ["#c0c0c0", "#c0c000", "#00c0c0", "#00c000", "#c000c0", "#c00000", "#0000c0"];
export const BAR_FRACTION = 0.75;
// pattern.js markers (barcode strip, flash square) end at 30% of the height
const MARKERS_BOTTOM = 0.3;
const PROBE_W = 320;
const PROBE_H = 180;

// shared with the test pattern in call.js so the reference is the same drawing code
export function drawBars(ctx, w, h) {
  BAR_COLORS.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect((i * w) / 7, 0, w / 7 + 1, h * BAR_FRACTION);
  });
}

// two RGBA pixel arrays of the same size --> PSNR in dB over R, G, B (alpha ignored).
// MSE = mean squared difference per channel; PSNR = 10 log10(255^2 / MSE). identical --> Infinity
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

// video element --> function that returns the current PSNR (dB, rounded) or null if no frame yet
export function makeProbe(video) {
  const make = () => Object.assign(document.createElement("canvas"), { width: PROBE_W, height: PROBE_H });
  // compare only the rows below the flash square (pattern.js draws the barcode across the top
  // and the flash square inside the bars) and above the bar/block boundary
  const top = Math.ceil(PROBE_H * MARKERS_BOTTOM) + 2;
  const barH = Math.floor(PROBE_H * BAR_FRACTION) - 2 - top;
  // draw the original at full 1280x720 and shrink it the same way the live video is shrunk
  const full = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
  drawBars(full.getContext("2d"), 1280, 720);
  const ref = make().getContext("2d", { willReadFrequently: true });
  ref.drawImage(full, 0, 0, PROBE_W, PROBE_H);
  const refPixels = ref.getImageData(0, top, PROBE_W, barH).data;
  const live = make().getContext("2d", { willReadFrequently: true });
  return () => {
    if (!video.videoWidth || video.readyState < 2) return null;
    // the browser scales whatever resolution arrived (720p, 480p, 360p) to 320x180
    live.drawImage(video, 0, 0, PROBE_W, PROBE_H);
    const value = psnr(live.getImageData(0, top, PROBE_W, barH).data, refPixels);
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : 99;
  };
}
