// The commands of a stroke plan (docs/plan-format.md), laid on a sheet in order; run-plan.mjs gives it the GPU sheet.
// Text fields (title, caption, criteria) are ignored.
import crypto from 'node:crypto';
import { step, dry, DEFAULTS } from '../physics/sheet.mjs';
import { createBrush, dip, stroke, candidateContact } from '../physics/brush.mjs';
import { measurePaper } from '../planner/washes/wetdry.mjs';
import { BOX, boxPigment } from '../palette/box.mjs';

const STEP_EVERY = 8; // sheet physics steps once per this many brush samples
const DRY_OPTIONS = { levelMax: 140, dt: 14 };
const WET_SHARE = 0.7; // share of contact cells that must be moist for requiredPaper 'wet'

/** The plan's first problem, as a message, or null when it can be run. */
export function planProblem(p) {
  const g = p.grid;
  if (!g || !(g.w > 0 && g.h > 0 && g.mmPerCell > 0)) return 'grid {w,h,mmPerCell} required';
  if (!Array.isArray(p.palette) || !p.palette.length) return 'palette of BOX pigment keys required';
  for (const k of p.palette) if (!BOX.some(b => b.key === k)) return `unknown pigment ${k}; see src/palette/box.mjs`;
  if (!Array.isArray(p.commands) || !p.commands.length) return 'commands required';
  for (const c of p.commands) {
    if (c.operation === 'dry') continue;
    if (c.operation !== 'stroke') return `unsupported operation ${c.operation} in ${c.id}`;
    if (!['flat', 'round'].includes(c.brush?.kind) || !(c.brush.widthMm > 0)) return `brush {kind,widthMm} required in ${c.id}`;
    if (!(c.load?.capacityMm3 > 0) || !(c.load.waterQuantityMm3 >= 0) || c.load.waterQuantityMm3 > c.load.capacityMm3) return `load out of range in ${c.id}`;
    for (const k of Object.keys(c.load.concentration ?? {})) if (!p.palette.includes(k)) return `${c.id} uses ${k}, not in the palette`;
    if (!Array.isArray(c.paths) || !c.paths.every(ps => Array.isArray(ps) && ps.length >= 2)) return `paths need two or more points in ${c.id}`;
  }
  return null;
}

export const planPigments = plan => plan.palette.map(k => ({ ...boxPigment(BOX.find(p => p.key === k)), key: k }));
export const planPaperOptions = plan => ({ ...plan.paper, seed: plan.paperSeed ?? 1, mmPerCell: plan.grid.mmPerCell,
  coldPress: plan.paper?.coldPress ? { ...plan.paper.coldPress, mmPerCell: plan.grid.mmPerCell } : undefined });

// The plan runner's own brush, createBrush's row model, as it has always been; on a GPU sheet row-brush-gpu.mjs lays it.
function brushFor(c, g, seed) {
  const b = c.brush;
  return createBrush({
    flat: b.kind === 'flat', radius: b.widthMm / 2 / g.mmPerCell, bristles: 24,
    loadWater: c.load.capacityMm3 / g.mmPerCell ** 2, belly: 12, give: 0.9,
    feed: b.feed ?? 0.4, free: b.free ?? 0.4, film: b.film ?? 0.25, wetMix: b.wetMix ?? 0.85,
    splay: 0.03, stiffness: Math.max(1, Math.round(3 / g.mmPerCell)), bridge: 0.98, bridgeSoft: 3,
    seed: seed + parseInt(crypto.createHash('sha256').update(c.id).digest('hex').slice(0, 7), 16),
  });
}

/** A stroke command's brush, dipped, and its paths in cells: { brush, upright, paths }. */
export function planStroke(plan, c) {
  const g = plan.grid, brush = brushFor(c, g, plan.paperSeed ?? 1);
  dip(brush, { water: c.load.waterQuantityMm3 / c.load.capacityMm3, conc: plan.palette.map(k => c.load.concentration?.[k] ?? 0) });
  const upright = c.brush.orientation === 'sweep' ? 'sweep' : false;
  const paths = c.paths.map(ps => ps.map(q => ({ x: q.x * g.w, y: q.y * g.h, p: q.p, r: (q.rMm ?? c.brush.widthMm / 2) / g.mmPerCell })));
  return { brush, upright, paths };
}

/**
 * Lay every command of `plan` on `sheet` and dry it at the end. Returns { strokes, operations }: what was done, in order.
 * `after(id)` runs after each command (and the closing dry), for a caller that looks at the sheet between them;
 * `closingDry` false leaves the sheet as the last command left it.
 */
export function executePlan(plan, sheet, { log = () => {}, warn = () => {}, after = () => {}, closingDry = true } = {}) {
  const operations = [];
  let strokes = 0;
  for (const c of plan.commands) {
    if (c.operation === 'dry') { dry(sheet, 30000, DEFAULTS, DRY_OPTIONS); operations.push({ id: c.id, operation: 'dry' }); log(`${c.id}: dried`); after(c.id); continue; }
    const { brush, upright, paths } = planStroke(plan, c);
    const cells = [...new Set(paths.flatMap(pts => candidateContact(brush, sheet, pts, { upright }).cells))];
    const before = measurePaper(sheet, cells);
    const paperOk = c.requiredPaper === 'dry' ? before.dry : c.requiredPaper === 'wet' ? before.moistShare >= WET_SHARE : true;
    if (!paperOk) warn(`${c.id}: wanted ${c.requiredPaper} paper, found moist share ${before.moistShare.toFixed(2)}`);
    let samples = 0;
    sheet.wetting = c.role === 'clean-water';
    for (const pts of paths) {
      stroke(brush, sheet, pts, { upright, between: () => { if (++samples % STEP_EVERY === 0) step(sheet, DEFAULTS); } });
      strokes++;
    }
    sheet.wetting = false;
    operations.push({ id: c.id, operation: 'stroke', role: c.role ?? 'paint', brush: brush.model, paths: c.paths.length, samples, requiredPaper: c.requiredPaper ?? null, moistShareBefore: +before.moistShare.toFixed(4), paperOk });
    log(`${c.id}: ${c.paths.length} path(s), ${c.role ?? 'paint'}`);
    after(c.id);
  }
  if (closingDry && plan.commands.at(-1)?.operation !== 'dry') { dry(sheet, 30000, DEFAULTS, DRY_OPTIONS); operations.push({ id: 'final dry', operation: 'dry' }); after('final dry'); }
  return { strokes, operations };
}
