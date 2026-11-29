// pattern.js --> the measured-run markers on the test pattern, read by the python receiver.
// ported from Caleb Webster's python-receiver branch (call.js there), split out so it can be tested.
//
// every frame: a barcode of Date.now() across the top, and a square that flashes white for the
// first 100 ms of each second. audio: a 1 kHz beep for the first 100 ms of each second.
// the python receiver (src/rtpscope/receiver) reads them: barcode --> end to end delay,
// flash vs beep --> measured a/v sync. layout + numbers must match receiver/pattern.py

export const PATTERN = {
  guard: [1, 0],
  dataBits: 42, // ms since epoch
  crcBits: 8,
  barcodeY: [0, 0.06],
  flashBox: [0.86, 0.1, 0.98, 0.3], // x0, y0, x1, y1
  flashMs: 100,
  beepHz: 1000,
  beepMs: 100,
};
PATTERN.cells = PATTERN.guard.length + PATTERN.dataBits + PATTERN.crcBits;

// crc-8, poly 0x07, over bits msb first
export function crc8(bits) {
  let crc = 0;
  for (const bit of bits) {
    const feedback = ((crc >> 7) & 1) ^ bit;
    crc = (crc << 1) & 0xff;
    if (feedback) crc ^= 0x07;
  }
  return crc;
}

export function barcodeBits(ms) {
  // 42 bits doesn't fit in a 32 bit int --> divide instead of shifting
  const data = [];
  for (let i = PATTERN.dataBits - 1; i >= 0; i--) data.push(Math.floor(ms / 2 ** i) % 2);
  const crc = crc8(data);
  const check = [];
  for (let i = PATTERN.crcBits - 1; i >= 0; i--) check.push((crc >> i) & 1);
  return [...PATTERN.guard, ...data, ...check];
}

// barcode strip + flash square for sender clock `ms`, drawn over whatever is on the canvas
export function drawMarkers(ctx, w, h, ms) {
  const [by0, by1] = PATTERN.barcodeY.map((y) => Math.round(y * h));
  barcodeBits(ms).forEach((bit, i) => {
    const x0 = Math.round((i * w) / PATTERN.cells);
    const x1 = Math.round(((i + 1) * w) / PATTERN.cells);
    ctx.fillStyle = bit ? "#fff" : "#000";
    ctx.fillRect(x0, by0, x1 - x0, by1 - by0);
  });
  const [fx0, fy0, fx1, fy1] = PATTERN.flashBox.map((v, i) => Math.round(v * (i % 2 ? h : w)));
  ctx.fillStyle = ms % 1000 < PATTERN.flashMs ? "#fff" : "#000";
  ctx.fillRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
}

// one beep at audio time `at`: open the gain for beepMs, with 2 ms ramps so it doesn't click
function beep(gain, at) {
  const seconds = PATTERN.beepMs / 1000;
  gain.setValueAtTime(0, at);
  gain.linearRampToValueAtTime(0.5, at + 0.002);
  gain.setValueAtTime(0.5, at + seconds - 0.002);
  gain.linearRampToValueAtTime(0, at + seconds);
}

// pattern audio track: beeps on each Date.now() second (same clock as the flash) + the mic if any.
// the audio clock and Date.now() aren't linked, so line them up again every time we schedule.
// adds the track to `stream`, returns a stop function
export async function patternAudio(stream) {
  // made before awaiting the mic prompt --> still inside the join click, so it's allowed to start
  const ctx = new AudioContext({ sampleRate: 48000 });
  const out = ctx.createMediaStreamDestination();
  // one oscillator that never stops, gated by a gain. a destination with nothing playing into it
  // stops producing audio at all, and the track would come out ~half as long as real time
  const osc = new OscillatorNode(ctx, { frequency: PATTERN.beepHz });
  const gate = new GainNode(ctx, { gain: 0 });
  osc.connect(gate).connect(out);
  osc.start();
  let next = Math.ceil(Date.now() / 1000) * 1000;
  const schedule = () => {
    const wall = Date.now();
    const audioNow = ctx.currentTime;
    // skip seconds we've already missed (tab was in the background)
    if (next < wall) next = Math.ceil(wall / 1000) * 1000;
    for (; next < wall + 500; next += 1000) beep(gate.gain, audioNow + (next - wall) / 1000);
  };
  schedule();
  const timer = setInterval(schedule, 200);
  let mic = null;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    ctx.createMediaStreamSource(mic).connect(out);
  } catch {}
  ctx.resume().catch(() => {});
  stream.addTrack(out.stream.getAudioTracks()[0]);
  return () => {
    clearInterval(timer);
    mic?.getTracks().forEach((track) => track.stop());
    ctx.close();
  };
}
