const fmt = (v, digits = 0) => (v == null || v === "" || Number.isNaN(Number(v)) ? "-" : Number(v).toFixed(digits));

export function hudText(row) {
  return [
    `${row.strategy} send ${row.rungName} ${fmt(row.sendBitrate != null ? row.sendBitrate / 1000 : null)} kb/s ${fmt(row.sendFps)} fps`,
    `  ${row.reason}`,
    `recv ${fmt(row.recvHeight)}p ${fmt(row.recvFps)} fps  ~${fmt(row.latencyMs)} ms  ${fmt(row.psnr, 1)} dB`,
    `loss ${fmt(row.loss != null ? row.loss * 100 : null, 1)}%  jitter ${fmt(row.jitterMs)} ms  ` +
      `buf ${fmt(row.jitterBufferMs)} ms  a/v ${fmt(row.avSyncMs)} ms`,
  ].join("\n");
}
