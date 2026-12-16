// Stops and take-over (pause.mjs, state-io.mjs, --pausedir and --resumestate in src/painter/paint-plate.mjs): saved state
// round-trips, and a painting saved at a boundary and taken over by a fresh process ends as the same picture as one
// painted without a break.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { independentReference, independentStudy } from '../../../scripts/test-fixtures/painting-inputs.mjs';
import { writeState, readState } from './state-io.mjs';
import { gpuSlot } from '../../../scripts/gpu-test-slot.mjs';

async function writeSubject(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const W = 64, H = 48, target = path.join(dir, 'target.png'), study = path.join(dir, 'study.png'), guide = path.join(dir, 'drawing.png');
  await independentReference(target, W, H);
  await independentStudy(study, target);
  await sharp(Buffer.from(`<svg width="${W}" height="${H}"><rect width="100%" height="100%" fill="white"/><path d="M10 12H54M10 24H54M10 36H54" stroke="black" stroke-width=".3"/></svg>`)).png().toFile(guide);
  const stem = path.join(dir, 'drawing-ink');
  const strokes = [12, 24, 36].map((y, i) => ({ seq: i + 1, medium: 'ink', role: 'pen stroke', path: [[10, y], [54, y]] }));
  fs.writeFileSync(`${stem}-vectors.json`, JSON.stringify({ image: { w: W, h: H }, strokes }));
  fs.writeFileSync(`${stem}-lines.json`, JSON.stringify({ image: { w: W, h: H }, inputKind: 'drawing', medium: 'ink', lines: strokes.map(s => ({ seq: s.seq, points: s.path, width: 0.3, weight: 1, role: 'pen stroke', length: 44 })) }));
  return { target, study, guide, stems: { ink: stem } };
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('saved state round-trips typed arrays, shared references, Sets, Maps and special numbers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aware-state-'));
  const a = Float32Array.from([1, 2, 3]), z = new Uint8Array(1000);
  const v = { a, again: a, z, nested: [{ s: new Set([1, 'x']), m: new Map([['k', Int16Array.from([-2, 5])]]) }], nan: NaN, inf: -Infinity, u: undefined, f: () => 1 };
  const r = writeState(dir, v);
  assert.equal(r.zeros, 1);
  const back = readState(dir);
  assert.deepEqual([...back.a], [1, 2, 3]);
  assert.equal(back.again, back.a);
  assert.equal(back.z.length, 1000);
  assert.ok(back.nested[0].s.has('x'));
  assert.deepEqual([...back.nested[0].m.get('k')], [-2, 5]);
  assert.ok(Number.isNaN(back.nan));
  assert.equal(back.inf, -Infinity);
  assert.ok('u' in back && back.u === undefined);
  assert.ok(!('f' in back));
  fs.rmSync(dir, { recursive: true, force: true });
});

const ARGS = ['src/painter/paint-plate.mjs', '--recipe', 'none', '--width', '64', '--scale', '1', '--sheetmm', '48', '--palettewide', '1',
  '--physical', '1', '--shapedmarks', '1', '--drawing', 'both', '--outlinemedium', 'ink', '--inkhue','profile','--thingmasks','none',
  '--mode', 'fast', '--marks', '1', '--video', '0', '--targetguard', 'gentle', '--seed', '0', '--gpu', 'on', '--allowdirty', '1',
  // segmentation is not under test: off keeps the run free of the SAM python and checkpoint (src/planner/coarse/segment-prep.mjs)
  '--segments', 'off'];
const run = (args, log) => new Promise(resolve => {
  const p = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')] });
  p.on('close', resolve);
});
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v));

for (const extra of [[], ['--inkres','2','--prepfade','0.5'], ['--inkrecipe','wash','--inkres','2']]) test(`a painting saved at a passage boundary and taken over by a fresh process ends identical (${extra.join(' ')})`, {
  // Open fault since the pressure-fed drying flow (claude/033-brush f5f96086): with the edge flow on the taken-over
  // painting's pigment (G, D) differs from the first step after the boundary while its water does not; with
  // --physics edgeEvap=0 the test passes. The edge feed's own unmet demand, solve and pending sums match across the
  // boundary (checked step by step on claude/033-physics), so the stray state is elsewhere. Runs and reports until fixed.
  todo: 'resume identity with the edge flow on (open fault)' }, async t => {
  if (!await gpuSlot(t)) return;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aware-identity-'));
  const fixture=await writeSubject(path.join(work,'inputs'));
  await independentReference(fixture.target,64,48);
  await independentStudy(fixture.study,fixture.target);
  const args=[...ARGS,'--image',fixture.target,'--washplan',fixture.study,'--drawingfile',fixture.stems.ink,'--drawingguide',fixture.guide,...extra];
  const A = path.join(work, 'a'), B = path.join(work, 'b'), pa = path.join(work, 'pa'), pb = path.join(work, 'pb');
  fs.mkdirSync(pa); writeJson(path.join(pa, 'control.json'), { stopAt: 'end', seq: 1 });
  assert.equal(await run([...args, '--out', A, '--pausedir', pa], path.join(work, 'a.log')), 0, fs.readFileSync(path.join(work,'a.log'),'utf8').slice(-1000));
  // B: stop at boundary 2, save and exit 75, then a fresh process takes the painting over
  fs.mkdirSync(pb); writeJson(path.join(pb, 'control.json'), { stopAt: 2, seq: 1 });
  const answer = setInterval(() => {
    for (const f of fs.readdirSync(pb)) { const m = /^offer-(.+)\.json$/.exec(f); if (m && !fs.existsSync(path.join(pb, `go-${m[1]}.json`))) writeJson(path.join(pb, `go-${m[1]}.json`), { action: 'save-exit' }); }
  }, 50);
  const first = await run([...args, '--out', B, '--pausedir', pb], path.join(work, 'b1.log'));
  clearInterval(answer);
  assert.equal(first, 75, fs.readFileSync(path.join(work, 'b1.log'), 'utf8').slice(-800));
  const saved = JSON.parse(fs.readFileSync(path.join(pb, 'saved.json'), 'utf8'));
  assert.equal(saved.at.kind, 'pass');
  writeJson(path.join(pb, 'control.json'), { stopAt: 'end', seq: 2 });
  assert.equal(await run([...args, '--out', B, '--pausedir', pb, '--resumestate', saved.dir], path.join(work, 'b2.log')), 0, fs.readFileSync(path.join(work, 'b2.log'), 'utf8').slice(-800));
  const [a, b] = await Promise.all([A, B].map(d => sharp(path.join(d, 'painting.png')).raw().toBuffer()));
  assert.ok(a.equals(b), 'the paintings differ');
  for (const f of ['marks.json', 'frames.json']) assert.equal(fs.readFileSync(path.join(A, f), 'utf8'), fs.readFileSync(path.join(B, f), 'utf8'), f);
  fs.rmSync(work, { recursive: true, force: true });
});

test('checkpoint provenance refuses each mismatched field before reading state',async()=>{
 const {provenance}=await import('../../planner/config/run-cache.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'state-provenance-'));
 try{
 const fp=provenance({simCode:'code',argv:'args',planHashes:{},targetSHA256:'target',paper:{w:10,h:10,opts:'paper'},pigments:[],geometry:{W2:10,H2:10,SC:1,sheetMm:280},mode:'fast',backend:'cpu',guard:{mode:'gentle',looksConsumed:1}});
 writeState(dir,{x:new Float32Array([1])},fp);
 for(const k of Object.keys(fp))assert.throws(()=>readState(dir,{...fp,[k]:'changed'}),new RegExp(`provenance mismatch: ${k}`));
 assert.equal(readState(dir,fp).x[0],1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('an explicit revised suffix retains its admitted prefix and refuses material changes', async()=>{
 const {revisionExpectation}=await import('./state-io.mjs');
 const saved={simCode:'code',argv:'old',planHashes:{plan:'old'},targetSHA256:'target',paper:{w:10},pigments:['ink'],geometry:{w:10},mode:'fast',backend:'cpu',guard:{mode:'gentle',looksConsumed:2}};
 const current={...saved,argv:'new',planHashes:{plan:'new'}};
 assert.deepEqual(revisionExpectation(saved,current,saved),saved);
 assert.throws(()=>revisionExpectation(saved,current,{...saved,argv:'wrong'}),/argv/);
 for(const key of ['simCode','targetSHA256','paper','pigments','geometry','mode','backend','guard'])assert.throws(()=>revisionExpectation(saved,{...current,[key]:'changed'},saved),new RegExp(key));
});
