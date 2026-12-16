import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { gpuSlot } from '../../scripts/gpu-test-slot.mjs';

const root = new URL('../..', import.meta.url).pathname;
const run = (plan, out, extra = []) => execFileSync(process.execPath, ['src/painter/run-plan.mjs', plan, '--out', out, ...extra], { cwd: root, stdio: 'pipe' });
const runStatus = (plan, out, extra = [], env = {}) => spawnSync(process.execPath, ['src/painter/run-plan.mjs', plan, '--out', out, ...extra], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
const tmp = (t, name) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const EXAMPLE = 'examples/plans/graded-wash.json';
// The last CPU plan runner's picture of the example (fixtures/README.md): the oracle the GPU runner is held to.
const LEGACY = path.join(root, 'src/painter/fixtures/graded-wash-legacy.png');
// Dawn finds no adapter by this name: the run sees a machine with no GPU
const NO_GPU = { DAWN_FLAGS: 'adapter=no-such-adapter-unpainting-test' };
const rgbOf = async file => { const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height }; };

// median grey of a band of rows across the middle of the sheet
const band = ({ data, w, h }, y0, y1) => {
  const v = [];
  for (let y = Math.floor(y0 * h); y < y1 * h; y++) for (let x = Math.floor(0.3 * w); x < 0.7 * w; x++) { const i = (y * w + x) * 3; v.push((data[i] + data[i + 1] + data[i + 2]) / 3); }
  return v.sort((a, b) => a - b)[v.length >> 1];
};
// the wash's rim: per column, the bluest pixel (blue over red) in the top and in the bottom half, averaged over columns
const rim = ({ data, w, h }) => {
  let top = 0, bottom = 0, cols = 0;
  for (let x = Math.floor(0.2 * w); x < 0.8 * w; x++, cols++) {
    let t = 0, b = 0;
    for (let y = 0; y < h; y++) { const i = (y * w + x) * 3, blue = data[i + 2] - data[i]; if (y < h / 2) t = Math.max(t, blue); else b = Math.max(b, blue); }
    top += t; bottom += b;
  }
  return { top: top / cols, bottom: bottom / cols };
};
const BANDS = [[0.18, 0.25], [0.35, 0.42], [0.55, 0.62], [0.75, 0.8]];

test('the example plan paints on the GPU what the CPU plan runner painted, recorded as a GPU run', async t => {
  if (!await gpuSlot(t)) return;
  const out = tmp(t, 'run-plan-gpu-');
  const log = run(EXAMPLE, out).toString();
  assert.match(log, /sheet backend: gpu/);
  const record = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  const plan = JSON.parse(fs.readFileSync(path.join(root, EXAMPLE), 'utf8'));
  assert.equal(record.backend, 'gpu');
  assert.equal(record.fallback, false);
  assert.equal(record.paper, 'gpu');
  assert.equal(record.picture, 'gpu optical');
  // every command ran in order, each stroke with the plan runner's row brush laid on the GPU, and the sheet dried there
  const strokes = plan.commands.filter(c => c.operation === 'stroke');
  assert.deepEqual(record.operations.map(o => o.id), plan.commands.map(c => c.id));
  assert.ok(record.operations.filter(o => o.operation === 'stroke').every(o => o.brush === 'row' && o.samples > 0));
  assert.equal(record.strokes, strokes.reduce((a, c) => a + c.paths.length, 0));
  assert.equal(record.gpu.rowStrokes, record.strokes, 'every stroke laid by the GPU row brush');
  assert.ok(record.gpu.steps > 0 && record.gpu.drys >= 1, 'the water moved and the sheet dried on the GPU');
  assert.equal(record.gpu.opticalFrames, 1, 'one picture composed on the GPU');
  assert.equal(record.gpu.frameBytes, plan.grid.w * plan.grid.h * 3, 'only the 8-bit picture came down for it');

  const got = await rgbOf(path.join(out, 'result.png')), want = await rgbOf(LEGACY);
  assert.deepEqual([got.w, got.h], [want.w, want.h]);
  // the oracle itself holds the wash: bands under the bare paper, and a blue rim
  assert.ok(BANDS.every(b => band(want, ...b) < 242) && rim(want).top > 8, 'the oracle holds the wash');
  const diffs = new Float64Array(got.data.length);
  for (let i = 0; i < got.data.length; i++) diffs[i] = Math.abs(got.data[i] - want.data[i]);
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length, sorted = Float64Array.from(diffs).sort();
  const p999 = sorted[Math.floor(0.999 * sorted.length)], bandsGot = BANDS.map(b => band(got, ...b)), bandsWant = BANDS.map(b => band(want, ...b));
  const rimGot = rim(got), rimWant = rim(want);
  t.diagnostic(`GPU vs CPU oracle: mean ${mean.toFixed(3)} levels, 99.9th percentile ${p999}, max ${sorted.at(-1)}; bands ${bandsGot} vs ${bandsWant}; rim ${rimGot.top.toFixed(1)}/${rimGot.bottom.toFixed(1)} vs ${rimWant.top.toFixed(1)}/${rimWant.bottom.toFixed(1)}`);
  assert.ok(mean <= 0.5, `mean difference ${mean.toFixed(3)} levels`);
  assert.ok(p999 <= 3, `99.9th percentile difference ${p999} levels`);
  bandsGot.forEach((v, k) => assert.ok(Math.abs(v - bandsWant[k]) <= 1, `band ${k}: ${v} against ${bandsWant[k]}`));
  assert.ok(Math.abs(rimGot.top - rimWant.top) <= 2 && Math.abs(rimGot.bottom - rimWant.bottom) <= 2, 'the rim keeps its strength');
});

test('with no GPU the plan stops, says so, and leaves the last good result as it was', t => {
  const out = tmp(t, 'run-plan-nogpu-');
  fs.writeFileSync(path.join(out, 'result.png'), 'last good');
  fs.writeFileSync(path.join(out, 'run.json'), '{"last":"good"}');
  const r = runStatus(EXAMPLE, out, [], NO_GPU);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no usable GPU.*GPU only; nothing was painted/s);
  assert.doesNotMatch(r.stdout, /sheet backend: cpu|: dried|path\(s\)/);
  assert.equal(fs.readFileSync(path.join(out, 'result.png'), 'utf8'), 'last good');
  assert.equal(fs.readFileSync(path.join(out, 'run.json'), 'utf8'), '{"last":"good"}');
  assert.deepEqual(fs.readdirSync(out).sort(), ['result.png', 'run.json'], 'no staged files left behind');
});

for (const mode of ['off', 'cpu']) test(`--gpu ${mode} is refused with guidance before anything runs`, t => {
  const out = tmp(t, 'run-plan-cpu-');
  const r = runStatus(EXAMPLE, out, ['--gpu', mode]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`--gpu ${mode}: plans run on the GPU only.*no CPU renderer`));
  assert.deepEqual(fs.readdirSync(out), []);
});

test('a plan naming a pigment outside its palette is rejected', t => {
  const plan = JSON.parse(fs.readFileSync(path.join(root, EXAMPLE), 'utf8'));
  plan.commands[1].load.concentration = { notapigment: 0.5 };
  const dir = tmp(t, 'run-plan-bad-');
  const file = path.join(dir, 'bad.json');
  fs.writeFileSync(file, JSON.stringify(plan));
  assert.throws(() => run(file, dir), /not in the palette/);
});

for (const [mmPerCell, cellsAcross] of [[0.396875, 384], [0.625, 320]]) {
  test(`a ${cellsAcross * mmPerCell} mm sheet with fractional brush stiffness keeps finite physics on the GPU`, async t => {
    if (!await gpuSlot(t)) return;
    const dir = tmp(t, 'run-plan-density-');
    const plan = JSON.parse(fs.readFileSync(path.join(root, EXAMPLE), 'utf8'));
    plan.grid = { w: cellsAcross, h: 160, mmPerCell };
    const file = path.join(dir, 'plan.json'), out = path.join(dir, 'painted');
    fs.writeFileSync(file, JSON.stringify(plan));
    run(file, out);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')).backend, 'gpu');
    const { data } = await rgbOf(path.join(out, 'result.png'));
    assert.ok(data.some((v, i) => v < plan.paperRGB[i % 3] - 10), 'the brush deposited visible paint');
    assert.ok(data.every(v => v > 0), 'invalid physics did not become black pixels');
  });
}
