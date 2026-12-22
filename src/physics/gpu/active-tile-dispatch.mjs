// Active-tile encoders for passes that previously dispatched over the whole sheet
// (stepfull.mjs efWatch and dryEnd fmix_wake). Keeps the active-tile dispatch contract in one small module.
export const EF_FOOT_DIRTY_OFFSET = 56; // CTR[14]: footprint (M == 1 || EVER == 1) changed since last efRefresh
const FMIX_WAKE_ARGS_OFFSET = 84; // ARGS[21..23]: (TL[ntiles], u.nAct, 1)

/**
 * Encode the edge-feed watch pass over the step's active tile list `TL` (`ef_watch_tiles` + `ef_watch_tiles_end`).
 * Tiles that just became dry are still in `TL` on the drying step; once they leave `TL`, their `EVER == 1` cells no
 * longer need scanning because `p5c_tile` flags `CTR[14]` on any `inFoot` transition.
 */
export function encodeEfWatch(sheet, pass) {
  if (!sheet.efOn || sheet.efWatchSkip) return;
  const watch = sheet.p?.ef_watch_tiles ?? sheet.pipe?.('ef_watch_tiles');
  const end = sheet.p?.ef_watch_tiles_end ?? sheet.pipe?.('ef_watch_tiles_end');
  if (watch && end && sheet.bg?.ef_watch_tiles && sheet.bg?.ef_watch_tiles_end) {
    pass.setPipeline(watch);
    pass.setBindGroup(0, sheet.bg.ef_watch_tiles);
    if (sheet.persistent) pass.dispatchWorkgroups(sheet.workers, 1);
    else if (sheet.resident) pass.dispatchWorkgroupsIndirect(sheet.b.ARGS, 0);
    else pass.dispatchWorkgroups(sheet.cap, 1);
    pass.setPipeline(end);
    pass.setBindGroup(0, sheet.bg.ef_watch_tiles_end);
    pass.dispatchWorkgroups(1);
    return;
  }
  const full = sheet.p?.ef_watch ?? sheet.pipe?.('ef_watch');
  const fullEnd = sheet.p?.ef_watch_end ?? sheet.pipe?.('ef_watch_end');
  pass.setPipeline(full);
  pass.setBindGroup(0, sheet.bg.ef_watch);
  pass.dispatchWorkgroups(Math.ceil(sheet.n / 256));
  pass.setPipeline(fullEnd);
  pass.setBindGroup(0, sheet.bg.ef_watch_end);
  pass.dispatchWorkgroups(1);
}

/**
 * Encode the post-dry film-mix wake pass: bump `CTR[15]` in one workgroup so every dry block outside `TL`
 * (including tiles that left `TL` during `dry()`) invalidates its stale `ST` stamp, then refresh only active tiles
 * in `TL` via indirect dispatch (`ARGS[21..23]`, byte offset 84).
 */
export function encodeFilmMixWake(sheet) {
  if (!sheet.bg?.fmix_wake || !sheet.K) return;
  const wake = sheet.p?.fmix_wake ?? sheet.pipe?.('fmix_wake');
  if (!wake) return;
  const enc = sheet.device.createCommandEncoder(), pass = enc.beginComputePass();
  pass.setPipeline(wake);
  pass.setBindGroup(0, sheet.bg.fmix_wake);
  pass.dispatchWorkgroups(1);
  const tiles = sheet.p?.fmix_wake_tiles ?? sheet.pipe?.('fmix_wake_tiles');
  if (tiles && sheet.bg?.fmix_wake_tiles && sheet.act?.length) {
    pass.setPipeline(tiles);
    pass.setBindGroup(0, sheet.bg.fmix_wake_tiles);
    pass.dispatchWorkgroupsIndirect(sheet.b.ARGS, FMIX_WAKE_ARGS_OFFSET);
  }
  pass.end();
  sheet.device.queue.submit([enc.finish()]);
}
