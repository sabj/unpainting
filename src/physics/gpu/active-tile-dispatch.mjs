// Active-tile encoders for passes that previously dispatched over the whole sheet
// (stepfull.mjs efWatch). Keeps the active-tile dispatch contract in one small module.
export const EF_FOOT_DIRTY_OFFSET = 56; // CTR[14]: footprint (M == 1 || EVER == 1) changed since last efRefresh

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
