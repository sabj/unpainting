import test from 'node:test';
import assert from 'node:assert/strict';
import { sweepFill, sweepAngle } from './sweep-fill.mjs';

const KIT = [38, 25.4, 7, 5];

test('a rectangle is laid back and forth in one run of loads, top down, its lanes level and overlapping, nothing left bare', () => {
  const r = sweepFill([{ points: [[0, 0], [200, 0], [200, 120], [0, 120]] }], { kitMm: KIT });
  assert.equal(r.brushMm, 38);
  assert.ok(r.uncovered < 0.01);
  // one zigzag, recharged every two lanes: each load starts where the last ended
  for (let q = 1; q < r.strokes.length; q++) assert.deepEqual(r.strokes[q].points[0], r.strokes[q - 1].points.at(-1));
  const ys = r.strokes.flatMap(s => s.points.map(p => p[1]));
  for (let q = 1; q < ys.length; q++) assert.ok(ys[q] >= ys[q - 1] - 1e-6, 'never goes back up');
  const levels = [...new Set(ys.map(y => y.toFixed(2)))].map(Number);
  for (let q = 1; q < levels.length; q++) assert.ok(levels[q] - levels[q - 1] < 38, 'lanes overlap');
});

test('no stroke of a fill is a ring: sweeps run one way, an edge stroke runs along the outline once', () => {
  const r = sweepFill([{ points: [[10, 0], [50, 5], [60, 40], [30, 55], [0, 35]] }], { kitMm: KIT });
  assert.ok(r.uncovered < 0.05);
  const edges = r.strokes.filter(s => s.radiusMm < r.brushMm / 2);
  assert.ok(r.strokes.filter(s => s.radiusMm < r.brushMm / 2).length <= 4, `${r.strokes.length} strokes`);
  for (const e of edges) { const a = e.points[0], b = e.points[e.points.length - 1]; assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 5, 'an edge stroke is not a closed ring'); }
});

test('a long slanting shape is swept along its length; a round one level', () => {
  const post = [[0, 0], [8, 0], [40, 70], [32, 70]];
  const d = (((sweepAngle(post) - Math.atan2(70, 32)) % Math.PI) + Math.PI) % Math.PI;
  assert.ok(Math.min(d, Math.PI - d) < 0.2);
  assert.equal(sweepAngle([[0, 0], [50, 0], [50, 40], [0, 40]]), 0);
});

test('every stroke stays inside the outline by the brush\'s own radius, so the brush edge meets it', () => {
  const r = sweepFill([{ points: [[0, 0], [100, 0], [100, 75], [0, 75]] }], { kitMm: KIT });
  for (const s of r.strokes) for (const [x, y] of s.points) assert.ok(y >= s.radiusMm - 0.6 && y <= 75 - s.radiusMm + 0.6 && x >= -0.6 && x <= 100.6);
});

test('retention: one fill uses only the declared kit and reports every final uncovered component', async () => {
  const { laneFill } = await import('./sweep-fill.mjs');
  const { strokeFootprint } = await import('./wash-coverage.mjs');
  const { loopsMask } = await import('./wash-strokes.mjs');
  const loops = [{points:[[5.37,5.12],[35.37,9.12],[35.37,17.12],[5.37,13.12]]}];
  const mm = .25, kit = [3,7], w = 180, h = 100;
  const plan = laneFill(loops, {kitMm:kit, mmPerCell:mm, spine:false});
  assert.ok(plan.strokes.length > 0);
  assert.ok(plan.strokes.every(s => kit.some(b => Math.abs(2 * s.radiusMm - b) < 1e-6)), 'no undeclared rigger');
  const contact = strokeFootprint(plan.strokes, w, h, mm), inside = loopsMask(loops,w,h,mm);
  let area=0, bare=0;
  for (let q=0;q<inside.length;q++) if(inside[q]) {area++; if(!contact[q]) bare++;}
  assert.ok(Math.abs(plan.uncovered - bare / area) < 1e-12);
  assert.equal(plan.unresolvedAreaMm2, bare * mm * mm);
  assert.equal(plan.unresolved.reduce((n,c) => n + c.areaMm2, 0), plan.unresolvedAreaMm2);
});

test('retention: a declared reserve grid keeps a tiny corner that fitted loops omit', async () => {
  const {laneFill}=await import('./sweep-fill.mjs');
  const {strokeFootprint}=await import('./wash-coverage.mjs');
  const w=60,h=40,mm=.25,mask=new Uint8Array(w*h);
  for(let y=12;y<26;y++) for(let x=22;x<38;x++) mask[y*w+x]=1;
  mask[12*w+21]=1;
  const plan=laneFill([{points:[[1,1],[14,1],[14,9],[1,9]]}],{kitMm:[1,2,4],mmPerCell:mm,
    keepOutGrid:{mask,width:w,height:h,mm},spine:false});
  const contact=strokeFootprint(plan.strokes,w,h,mm);
  assert.ok(contact.some(Boolean));
  assert.ok(contact.every((v,q)=>!v||!mask[q]),'every reserve cell survives, including the isolated corner');
  assert.ok(plan.strokes.every(s=>[1,2,4].includes(2*s.radiusMm)));
});

test('growMm >= mmPerCell never paints the padded bounding-box frame or falsely clamps edges against empty keepOutGrid', async () => {
  const { laneFill } = await import('./sweep-fill.mjs');
  const loops = [{ points: [[20, 20], [55, 22], [52, 50], [22, 48]] }];
  const mm = 0.75, growMm = 1.2, w = 120, h = 120;
  const emptyReserve = new Uint8Array(w * h);
  const plan = laneFill(loops, { kitMm: [1.2, 3, 5, 7, 10, 17], mmPerCell: mm, growMm, keepOutGrid: { mask: emptyReserve, width: w, height: h, mm }, spine: false });
  assert.ok(plan.strokes.length > 0);
  const pad = 2 + Math.ceil(growMm / mm);
  const boxMargin = pad * mm;
  for (const st of plan.strokes) {
    for (const [x, y] of st.points) {
      assert.ok(x >= 20 - growMm - mm && x <= 55 + growMm + mm, `stroke x=${x} escaped polygon+growMm toward padded box border (${20 - boxMargin}..${55 + boxMargin})`);
      assert.ok(y >= 20 - growMm - mm && y <= 50 + growMm + mm, `stroke y=${y} escaped polygon+growMm toward padded box border (${20 - boxMargin}..${50 + boxMargin})`);
    }
  }
  assert.ok(plan.uncovered < 0.05, `empty keepOutGrid must not shrink lanes away from polygon edges (uncovered=${plan.uncovered})`);
});

test('a wide brush runs over a speck of kept paper, and a small one goes round a small light', async () => {
  const { laneFill } = await import('./sweep-fill.mjs');
  const mm = .5, box = (w, h) => [{ points: [[0, 0], [w, 0], [w, h], [0, h]] }], kit = [1.2, 3, 5, 10, 17, 38];
  const grid = (w, h, kept) => { const W = w / mm + 4, H = h / mm + 4, mask = new Uint8Array(W * H); for (const [x, y, n] of kept) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) mask[(y / mm + j) * W + x / mm + i] = 1; return { mask, width: W, height: H, mm }; };
  // a wall 200 x 120 mm with four dots of 0.5 mm: it used to leave a fifth of such a wall bare round them
  const dots = [[60, 40, 1], [100, 70, 1], [140, 50, 1], [120, 90, 1]], wall = laneFill(box(200, 120), { kitMm: kit, mmPerCell: mm, spine: false, keepOutGrid: grid(200, 120, dots) });
  assert.ok(wall.uncovered < .005, `bare ${wall.uncovered}`);
  const plain = laneFill(box(200, 120), { kitMm: kit, mmPerCell: mm, spine: false });
  assert.deepEqual(wall.strokes, plain.strokes);
  // a light 10 mm across in the same wall is kept, and so is one of 1 mm in a shape 12 mm across
  for (const [w, h, light] of [[200, 120, [100, 60, 20]], [12, 9, [5, 4, 2]]]) {
    const kept = laneFill(box(w, h), { kitMm: kit, mmPerCell: mm, spine: false, keepOutGrid: grid(w, h, [light]) });
    const [x, y, n] = light, inLight = (px, py) => px > x + .3 && px < x + n * mm - .3 && py > y + .3 && py < y + n * mm - .3;
    assert.ok(!kept.strokes.some(s => s.points.some(q => inLight(q[0], q[1]))), `a stroke runs through the light of ${w} mm`);
  }
});
