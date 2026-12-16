// The pen kernel (pen-gpu.mjs) against pen.mjs penStroke: real strokes from the mittens drawing, on dry paper and across a
// damp wash, at the nib's own speed. The kernel's f32 relaxation against the CPU's f64 Dijkstra.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openGpu } from './stepfull.mjs';
import { LiveSheet } from './live-sheet.mjs';
import { createPen, dipPen, penStroke } from '../pen.mjs';
import { makePaper } from '../paper.mjs';
import { createSheet, deposit, DEFAULTS } from '../sheet.mjs';

const W = 250, H = 186, MM = 70 / W;
const PIGS = [{ K: [0.6, 0.62, 0.66], S: [0.05, 0.05, 0.05], rho: 0.05, omega: 3, gamma: 0.1 }, { K: [0.3, 0.45, 0.7], S: [0.04, 0.04, 0.04], rho: 0.05, omega: 1, gamma: 0.2 }];
const { strokes } = JSON.parse(fs.readFileSync(new URL('./fixtures/mittens-pencil-strokes.json', import.meta.url)));
const paths = strokes.slice(0, 40).map(s => s.path.map(([x, y], i, all) => ({ x: x / MM, y: y / MM, p: 0.3 + 0.6 * s.dark, v: 0.8 + 0.8 * Math.sin(Math.PI * i / all.length) })));
// and two lines across the masking fluid and the damp wash, one held still for a moment (a blot)
paths.push([{ x: 8, y: 30, p: 0.7, v: 1 }, { x: 120, y: 95, p: 0.5, v: 0.6 }, { x: 200, y: 110, p: 0.8, v: 1.2 }], [{ x: 40, y: 25, p: 0.9, dwell: 3 }, { x: 140, y: 70, p: 0.6, v: 0.5 }, { x: 150, y: 120, p: 0.6, v: 0.5 }]);
const paper = () => makePaper(W, H, { seed: 9, mmPerCell: MM, coldPress: { mmPerCell: MM } });
const make = () => { const s = createSheet(paper(), PIGS); for (let y = 60; y < 130; y++) for (let x = 90; x < 170; x++) { deposit(s, y * W + x, 0.12, [0, 0.01]); s.s[y * W + x] = 0.3 * s.paper.capacity[y * W + x]; } s.resist = new Uint8Array(s.n); for (let y = 20; y < 40; y++) for (let x = 20; x < 60; x++) s.resist[y * W + x] = 1; return s; };
const pens = () => paths.map((_, i) => { const p = createPen({ nib: 1, flex: 1.5, reach: 12, travel: 1.5, reservoir: 250, drop: 2, strength: 0.8 }); dipPen(p, [7, 0], i % 3 ? 1 : 0.2); return p; });

test('the pen kernel lays the ink pen.mjs lays, on dry paper, under masking fluid and across a damp wash', async t => {
  const { create, globals } = await import('webgpu'); Object.assign(globalThis, globals);
  let device; try { ({ device } = await openGpu(create([]))); } catch (e) { if (process.env.GPU_REQUIRED === '1') throw e; return t.skip(e.message); }
  const cpu = make(), cpuPens = pens(); paths.forEach((p, i) => penStroke(cpuPens[i], cpu, p));
  const shell = make(), live = await LiveSheet.create(device, { sheet: shell, O: DEFAULTS }), gpuPens = pens();
  t.after(() => live.destroy());
  for (let i = 0; i < paths.length; i++) await live.pen(gpuPens[i], paths[i]);
  const { fields } = await live.read();
  const rel = (a, b) => { let m = 0, top = 0, sum = 0, sa = 0; for (let i = 0; i < a.length; i++) { m = Math.max(m, Math.abs(a[i] - b[i])); top = Math.max(top, Math.abs(b[i])); sum += b[i]; sa += a[i]; } return { worst: m / (top || 1), total: Math.abs(sa - sum) / (Math.abs(sum) || 1) }; };
  const e = { W: rel(fields.W, cpu.W), s: rel(fields.s, cpu.s), D0: rel(fields.D[0], cpu.D[0]), P0: rel(fields.P[0], cpu.P[0]), G0: rel(fields.G[0], cpu.G[0]) };
  const ink = gpuPens.map((p, i) => Math.abs(p.ink - cpuPens[i].ink) / cpuPens[i].capacity);
  let inked = 0; for (const v of cpu.D[0]) if (v > 0) inked++;
  console.log('pen:', inked, 'inked cells', JSON.stringify(e), 'ink left, worst', Math.max(...ink).toExponential(2));
  assert.ok(inked > 1500);
  assert.ok(cpu.G[0].some(v => v > 0), 'ink stood on the masking fluid');
  // measured: 2e-6 to 3e-6 of the largest value in a cell, totals within 1.4e-7, ink left within 6e-7 of the reservoir
  for (const [k, v] of Object.entries(e)) { assert.ok(v.total < 1e-6, `${k} total ${v.total}`); assert.ok(v.worst < 2e-5, `${k} worst ${v.worst}`); }
  assert.ok(Math.max(...ink) < 1e-5, 'ink left in each pen');
  assert.deepEqual(fields.M, Uint8Array.from(cpu.M));
});
