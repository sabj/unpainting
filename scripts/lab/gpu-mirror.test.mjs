import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generate } from './sync-site-media.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const uniforms = code => [...code.match(/const UF = \[([\s\S]*?)\];/)[0].matchAll(/'([A-Za-z0-9]+)'/g)].map(m => m[1]);
// the drying and absorption lines of phase 1 (their pigment loops walk the pigments differently)
const phase1Block = wgsl => {
  const start = wgsl.indexOf('let wv = max(0.0, W[i] - u.dt');
  return wgsl.slice(start, wgsl.indexOf('var wn = wv;', start)).replace(/\s+/g, ' ').trim();
};

test("the lab's WebGPU uniform block matches the 0.5 stepfull engine (including mmPerCell, edgeFlowDepth)", () => {
  const lab = uniforms(read('demos/lab/media/gpu/stepfull.js'));
  for (const k of ['mmPerCell', 'edgeFlowDepth']) assert.ok(lab.includes(k), `lab uniforms lack ${k}`);
  const cli = uniforms(read('src/physics/gpu/stepfull.mjs'));
  assert.deepEqual(lab, cli);
});

test("the lab mirrors stepfull WGSL and delegates wet boxes to GPU edge geometry", async () => {
  const lab = read('demos/lab/media/gpu/stepfull.wgsl'), cli = read('src/physics/gpu/stepfull.wgsl');
  assert.ok(!/localDryFraction|edgeEvap/.test(phase1Block(lab)) && !/localDryFraction|edgeEvap/.test(cli), 'no local edge rule in exact phase1 or CLI');
  assert.equal(lab.replace(/^\/\/ Generated from .*?\n/, ''), cli);
  const host = read('demos/lab/media/gpu/stepfull.js');
  assert.match(host, /edgeFeedWgsl\(/);
  for (const k of ['flowTime(', 'poreTime(']) assert.ok(host.includes(k), `lab sheet lacks ${k}`);
  assert.match(host, /new GpuEdgeGeometry\(this\.device\)/);
  assert.match(host, /this\.edgeGeometryGpu\.refresh\(this\)/);
  assert.doesNotMatch(host, /\bwetBoxes\s*\(/, 'do not restore CPU wet-box discovery');
});

test("the lab hands the sheet's real cell size to its WebGPU sheet and keeps the default edge depth", () => {
  const live = read('demos/lab/media/gpu/live-sheet.js');
  assert.match(live, /mmPerCell: sheet\.paper\?\.mmPerCell > 0 \? sheet\.paper\.mmPerCell/);
  const code = read('demos/lab/media/gpu/stepfull.js');
  assert.match(code, /edgeFlowDepth: o\.edgeFlowDepth \?\? 0\.06/);
});

test('every file under demos/lab/media is generated from src/physics or a named lab-only file', () => {
  const LAB_ONLY = new Set(['dryer.js', 'lab-media.js', 'mixing.js', 'papers.js', 'pigments.js']);
  const base = path.join(ROOT, 'demos', 'lab', 'media'), made = generate();
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const orphans = walk(base).map(f => path.relative(base, f).split(path.sep).join('/')).filter(r => !made.has(r) && !LAB_ONLY.has(r));
  assert.deepEqual(orphans, [], 'stale copies the sync no longer produces (the browser never loads them)');
});


test('Paint Lab consumes the parallel round arguments and continues before backrun', async () => {
  const { GpuSheet } = await import('../../demos/lab/media/gpu/stepfull.js');
  const { levelBudget } = await import('../../src/physics/gpu/film-level-host.mjs');
  const calls = [], pass = {
    setPipeline(name) { this.name = name; }, setBindGroup() {}, end() {},
    dispatchWorkgroups(groups) { calls.push([this.name, 'direct', groups]); },
    dispatchWorkgroupsIndirect(buffer, offset) { calls.push([this.name, buffer, offset]); },
  };
  const host = { o: { dt: .1, level: 1 }, K: 1, n: 256, ntiles: 1, cap: 1, timeChunks: 1,
    flowTime: { iters: 0 }, poreTime: { iters: 0 }, act: [0], lv: { ...levelBudget(), iters: 1, subs: 1 },
    b: { LVX: 'boxes', LVI: 'round-arguments' }, p: new Proxy({}, { get: (_, key) => key }), bg: {},
    lvMm: () => 0.3, lvPipe: (name, c) => `${name}#${JSON.stringify(c)}`,
  };
  GpuSheet.prototype.lvEncode.call(host, pass);
  const rounds = calls.filter(([name]) => /^lv_s[12]#/.test(name));
  assert.equal(rounds.length, 2);
  for (let r = 0; r < 1; r++) for (let k = 0; k < 2; k++) {
    assert.deepEqual(rounds[2 * r + k].slice(1), ['direct', 1]);
  }
  assert.deepEqual(calls.find(([name]) => name === 'lv_subs'), ['lv_subs', 'direct', 1]);
  const more = calls.findIndex(([name]) => name === 'lv_transport_continue#{"LVROUND":1}');
  assert.ok(more > calls.findIndex(([name]) => name.startsWith('lv_s2#')));
  assert.ok(more < calls.findIndex(([name]) => name === 'lv_br_a'));
  assert.deepEqual(calls[more].slice(1), ['direct', host.lv.boxes]);
});
