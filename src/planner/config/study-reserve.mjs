import { createHash } from 'node:crypto';

// Take the measurement where the study chooses its lights. A later step can
// move a light without changing the amount of paper the plan leaves bare.
export function measureReserve(mask) {
  let cells = 0;
  for (const cell of mask) cells += Number(Boolean(cell));
  const sha256 = createHash('sha256').update(mask).digest('hex');
  return { cells, totalCells: mask.length, share: mask.length ? cells / mask.length : 0, sha256 };
}

// Check on the original grid before shrinking a saved plan. Older plans
// recorded the count before Auto added source highlights to the mask.
export function matchesReserve(mask, reserve, w, h) {
  if (!mask) return !reserve?.cells && reserve?.sha256 === undefined && !reserve?.studyOnly;
  if (!(mask instanceof Uint8Array) || mask.length !== w * h) return false;
  const actual = measureReserve(mask);
  if (!reserve) return actual.cells === 0;
  return reserve.cells === actual.cells && reserve.totalCells === actual.totalCells &&
    (reserve.sha256 === actual.sha256 || (!reserve.studyOnly && reserve.sha256 === undefined));
}
