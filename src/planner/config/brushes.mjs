// --physical 1: brushes sized from a physical sheet and real brushes (src/planner/config/brushes.json), so every resolution uses the
// same brushes and pixel sizes are outputs. --sheetmm overrides the sheet's width.
// A brush's reach is half its belly or flat width; one load lays water ml / (uptake ml per cm2 x stroke width cm) cm.
import fs from 'fs';
import path from 'path';
import {TUFT} from '../../physics/tuft-section.mjs';

/**
 * The kit brush an authored brush ({shape, widthMm}) is: the file's entry for its shape, at the authored width. A mop, a
 * rigger and a flat hold water in proportion to their width (their load lays the same length of line at any width); a
 * round's water follows the file's rounds, interpolated on width (a #8 to a #24) and carried past them at the same rate.
 * Its `tuft` (belly, spring, tip) is the file's own for the shape; a round and a flat keep the wash brush's.
 */
export function kitBrushOf(cfg, { shape = 'round', widthMm }) {
  if (!(widthMm > 0)) throw Error('an authored brush needs a width');
  const B = cfg.brushes, anchor = { mop: 'mop', rigger: 'rigger', flat: 'flat1in' }[shape];
  if (shape !== 'round' && !anchor) throw Error(`no kit brush for shape ${shape}`);
  if (anchor) { const a = B[anchor]; return { shape, kit: anchor, widthMm, water_ml: a.water_ml * widthMm / a.width_mm, tuft: a.tuft ?? null }; }
  const rounds = Object.entries(B).filter(([k, b]) => /^round\d+$/.test(k) && b.water_ml > 0).sort((a, b) => a[1].width_mm - b[1].width_mm);
  const at = (lo, hi) => lo.water_ml * (widthMm / lo.width_mm) ** (Math.log(hi.water_ml / lo.water_ml) / Math.log(hi.width_mm / lo.width_mm));
  const j = rounds.findIndex(([, b]) => b.width_mm >= widthMm), i = j < 0 ? rounds.length - 1 : Math.max(j, 1);
  const near = rounds.reduce((m, r) => (Math.abs(Math.log(r[1].width_mm / widthMm)) < Math.abs(Math.log(m[1].width_mm / widthMm)) ? r : m));
  // outside the kit's rounds the water grows with the width: a belly wider than the #24 is a mop's (about 1 ml per 20 mm), a line narrower than the #4 a liner's
  const top = rounds.at(-1)[1], low = rounds[0][1];
  const water = widthMm > top.width_mm ? top.water_ml * widthMm / top.width_mm : widthMm < low.width_mm ? low.water_ml * widthMm / low.width_mm : at(rounds[i - 1][1], rounds[i][1]);
  return { shape, kit: near[0], widthMm, water_ml: water, tuft: null };
}

/** One physical load law for the sheet and its scrap. A shortened contact uses the part of the belly it reaches. */
export function strokeLoadCellsFor(cfg, kit, r, mmPerCell, tech) {
  const B = cfg.brushes, widthMm = Math.min(kit?.widthMm ?? Infinity, 2 * r * mmPerCell);
  const names = ['rigger', 'round4', 'round8', 'round12', 'round16', 'round20', 'round24', 'flat1in', 'mop'].filter(k => B[k]);
  const name = names.find(k => B[k].width_mm / 2 / mmPerCell >= r * .999) ?? names.at(-1);
  const actual = kit ? kitBrushOf(cfg, { ...kit, widthMm }) : { widthMm: B[name].width_mm, water_ml: B[name].water_ml };
  const uptake = cfg.uptake_ml_per_cm2[tech] ?? cfg.uptake_ml_per_cm2['wet on dry'];
  return actual.water_ml / (uptake * actual.widthMm / 10) * 10 / mmPerCell;
}

export function loadPhysical({ root, opt, num, W2, H2 = W2 }) {
  if (num('physical', 0) <= 0) return null;
  const cfg = JSON.parse(fs.readFileSync(path.join(root, opt('brushes', 'src/planner/config/brushes.json')), 'utf8'));
  // the picture fitted inside the sheet turned to its orientation, unless --sheetmm fixes the width
  const sh = cfg.sheet, fit = Math.min(sh.width_mm / Math.min(W2, H2), sh.height_mm / Math.max(W2, H2));
  const mmPerCell = opt('sheetmm', '') !== '' ? num('sheetmm', sh.width_mm) / W2 : fit, mm = mmPerCell * W2;
  const B = name => cfg.brushes[name];
  const half = name => B(name).width_mm / 2 / mmPerCell;
  const washSet = ['rigger', 'round4', 'round8', 'round12', 'round16', 'round20', 'round24', 'flat1in', 'mop'].filter(k => B(k));
  // the smallest real brush that reaches r cells
  const pick = r => washSet.find(k => half(k) >= r * 0.999) ?? washSet[washSet.length - 1];
  const uptake = tech => cfg.uptake_ml_per_cm2[tech] ?? cfg.uptake_ml_per_cm2['wet on dry'];
  const loadCm = (name, tech) => B(name).water_ml / (uptake(tech) * B(name).width_mm / 10);
  const loadCells = (name, tech) => loadCm(name, tech) * 10 / mmPerCell;
  // --washbrush name: the biggest brush a wash passage may use, instead of the kit's wash role. Foliage is dabbed with
  // a round about the size of a clump, not swept with a mop.
  // --floorbrush name: the smallest brush a wash passage may use, instead of the kit's floor role (the rigger, 1.2 mm).
  // Strips narrower than the floor brush need a smaller one, or every darker pass paints across them.
  const R = { ...cfg.roles, ...(opt('washbrush', '') ? { wash: opt('washbrush', '') } : {}), ...("" ? { floor: "" } : {}) };
  if (!B(R.wash)) throw new Error(`--washbrush: no brush ${R.wash} in ${opt('brushes', 'src/planner/config/brushes.json')}`);
  if (!B(R.floor)) throw new Error(`--floorbrush: no brush ${R.floor} in ${opt('brushes', 'src/planner/config/brushes.json')}`);
  const kitLoadCells = (kit, tech) => (kitBrushOf(cfg, kit).water_ml / (uptake(tech) * kit.widthMm / 10)) * 10 / mmPerCell;
  // Author names are labels; explicit shape takes precedence over a name such as "mop".
  const strokeLoadCells = (kit, r, tech) => strokeLoadCellsFor(cfg, kit, r, mmPerCell, tech);
  const P = { kitBrush: kit => kitBrushOf(cfg, kit), kitLoadCells, strokeLoadCells, cfg, mm, mmPerCell, half, pick, loadCm, loadCells, floorR: half(R.floor), washR: half(R.wash), detailR: half(R.detail), dragW: B(R.drag).width_mm / mmPerCell, dragLoad: loadCells(R.drag, 'dry brush') };
  P.summary = () => washSet.map(k => `${k} ${B(k).width_mm} mm = ${(2 * half(k)).toFixed(1)} px, a load lays ${loadCm(k, 'wet on dry').toFixed(0)} cm (${loadCells(k, 'wet on dry').toFixed(0)} px) wet on dry`).join('; ') + `; dry brush ${B(R.drag).width_mm} mm = ${P.dragW.toFixed(1)} px, ${loadCm(R.drag, 'dry brush').toFixed(0)} cm a load`;
  return P;
}

/**
 * A path cut into loads: the brush is reloaded where the water it released runs out. A load is spent only on paper it
 * paints: `lays(p)` (default: everywhere) says whether the brush at p touches paper it may paint, and a stretch over a
 * reserve or outside the passage's edge spends none of it. So every load but the last has painted its full length, and
 * a last stretch that paints nothing stays with the load before it rather than being dipped for.
 */
export function splitLoads(pts, loadLen, lays = null) {
  if (!(loadLen > 0) || pts.length < 2) return [pts];
  const out = []; let cur = [pts[0]], run = 0;
  const between=(a,b,t)=>{if(t===1)return b;const p={...a};for(const k of Object.keys(b))if(typeof b[k]==='number')p[k]=(a[k]??b[k])+(b[k]-(a[k]??b[k]))*t;return p;};
  for (let i = 1; i < pts.length; i++) {
    const a=pts[i-1],b=pts[i],length=Math.hypot(b.x-a.x,b.y-a.y);
    // Sample a clipped journey at sheet-cell spacing; an uncut straight lane
    // still reloads at its physical distance, independent of authored vertices.
    const steps=Math.max(1,Math.ceil(length));
    let from=a;
    for(let j=1;j<=steps;j++){
      const to=between(a,b,j/steps);let distance=Math.hypot(to.x-from.x,to.y-from.y);
      if((to.p??1)>=TUFT.liftPressure&&(!lays||lays(to))){
        while(distance>loadLen-run){
          const cut=between(from,to,(loadLen-run)/distance);
          cur.push(cut);out.push(cur);cur=[cut];run=0;from=cut;distance=Math.hypot(to.x-from.x,to.y-from.y);
        }
        run+=distance;
      }
      cur.push(to);from=to;
      if(run>=loadLen&&(i<pts.length-1||j<steps)){out.push(cur);cur=[to];run=0;}
    }
  }
  if (cur.length > 1 && (!lays || run > 0 || !out.length)) out.push(cur); else if (out.length) out[out.length - 1].push(...cur.slice(1));
  return out;
}

// Loads that join without a seam: each fresh load starts `feather` cells back over the end of the
// last one, and both sides ramp their pressure across that overlap so the two deposits sum to
// about one. Plain splitLoads leaves a darker band at every reload across broad glazes.
export function splitLoadsFeathered(pts, loadLen, feather, lays = null) {
  const loads = splitLoads(pts, loadLen, lays);
  if (loads.length < 2 || !(feather > 0)) return loads;
  const len = q => { const d = [0]; for (let i = 1; i < q.length; i++) d.push(d[i - 1] + Math.hypot(q[i].x - q[i - 1].x, q[i].y - q[i - 1].y)); return d; };
  const ramp = (q, fromStart) => { const d = len(q), L = d.at(-1); return q.map((p, i) => { const t = fromStart ? d[i] / feather : (L - d[i]) / feather; const k = Math.max(0.15, Math.min(1, t)); return { ...p, p: (p.p ?? 1) * k }; }); };
  const out = [];
  for (let j = 0; j < loads.length; j++) {
    let q = loads[j];
    if (j > 0) { const prev = loads[j - 1], d = len(prev), back = []; for (let i = prev.length - 1; i >= 0 && d.at(-1) - d[i] <= feather; i--) back.unshift(prev[i]); q = [...back.slice(0, -1), ...q]; q = ramp(q, true); }
    if (j < loads.length - 1) q = ramp(q, false);
    out.push(q);
  }
  return out;
}

/** Whether a brush at point p touches paper it may paint on this sheet: inside its clip and off any resist, the rule the
 *  stroke's own footprint follows. Off the sheet it paints nothing. */
export const paintsHere = sheet => p => {
  const x = Math.round(p.x), y = Math.round(p.y);
  if (x < 0 || y < 0 || x >= sheet.w || y >= sheet.h) return false;
  const i = y * sheet.w + x;
  return !sheet.resist?.[i] && (!sheet.clip || Boolean(sheet.clip[i]));
};
