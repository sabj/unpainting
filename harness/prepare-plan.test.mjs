import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readChoice } from './choice.mjs';
import { planNumbers } from './plan-data.mjs';
import { readPrepared, writePrepared } from './prepared.mjs';
import { collectResults } from './run.mjs';
import { SHEET_FILES } from './work-sheets.mjs';
import {
  compileCacheKey,
  createCompileCache,
  outputDirOccupied,
  clearPlanOutput,
  readKeptPlanNote,
  hasCompiledPlanFiles,
  lookPlanFor,
  reusablePreparedRecord,
  inspectPreparedPlan,
  isPreparedUnitReady,
  isPreparedPaintingReady,
  prepareSubject,
} from './prepare-plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-prepare-plan-'));

function makeSpec(dir, overrides = {}) {
  return {
    id: 'mittens-closeup-qs',
    variant: null,
    source: { sha256: 'src-sha-1', abs: path.join(dir, 'source.png') },
    sheet: { cells: 1086, widthMm: 282.36, heightMm: 376.48 },
    studies: [
      { sha256: 'pin-1', abs: path.join(dir, 'study1.png') },
      { sha256: 'pin-2', abs: path.join(dir, 'study2.png') },
      { sha256: 'pin-3', abs: path.join(dir, 'study3.png') },
    ],
    ...overrides,
  };
}

function makeRun(folder, spec) {
  return {
    spec,
    record: {
      out: path.join(folder, 'painting'),
      sheet: spec.sheet,
      studies: spec.studies,
      masks: { receipt: null },
      failure: null,
      seconds: 0,
      results: null,
    },
  };
}

async function writeValidPlanDir(planDir, { cells = 1086, widthMm = 282.36, washes = 2, admission = { backend: 'gpu', calls: 4, strokes: 12 }, paints = ['sapgreen', 'ultramarine'], withLog = 'original plan log\n' } = {}) {
  fs.mkdirSync(planDir, { recursive: true });
  const passes = Array.from({ length: washes }, (_, i) => ({
    stage: i + 1,
    layer: i,
    kind: 'wash',
    thing: `wash ${i + 1}`,
    areaMm2: 120,
    widestBrushMm: 10,
    colour: [120, 140, 160],
    outline: [[[0, 0], [10, 0], [10, 10]]],
    strokes: [{ points: [[1, 1, 0.5], [9, 9, 0.5]] }, { points: [[2, 2, 0.5], [8, 8, 0.5]] }],
  }));
  fs.writeFileSync(path.join(planDir, 'value-plan.json'), JSON.stringify({
    summary: { shapes: 2, washes, plannedStrokes: washes * 2, stages: washes },
    passes,
  }));
  fs.writeFileSync(path.join(planDir, 'plan-to-edit.json'), JSON.stringify({ washes: [] }));
  fs.writeFileSync(path.join(planDir, 'study-shapes.json'), JSON.stringify({
    shapes: [{ n: 1, polygons: [[[0, 0], [10, 0], [10, 10]]] }],
  }));
  await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ddd' } })
    .png()
    .toFile(path.join(planDir, 'subject-stage-7.png'));
  fs.writeFileSync(path.join(planDir, 'final-plan.bin'), Buffer.from('kept-plan-binary-payload'));
  const note = {
    ...(admission !== undefined ? { admission } : {}),
    kind: 'the final painting\'s wash plan',
    w: cells,
    h: 1448,
    sheetWidthMm: widthMm,
    paints,
    pigments: paints,
    washes,
    hash: '75199b3eab01bb2c',
  };
  fs.writeFileSync(path.join(planDir, 'final-plan.json'), JSON.stringify(note, null, 1) + '\n');
  if (withLog != null) fs.writeFileSync(`${planDir}.log`, withLog);
}

async function loadFromDisk(r, plate) {
  const results = collectResults(plate, 'plan');
  const vp = JSON.parse(fs.readFileSync(path.join(plate, 'value-plan.json'), 'utf8'));
  return {
    ok: true,
    ...await planNumbers({ plate, planPreview: results.planPreview, run: r.record, script: null }),
    passes: (vp.passes ?? []).map(p => ({ stage: p.stage ?? null, layer: p.layer ?? null, strokes: p.strokes?.length ?? 0 })),
    planPreview: results.planPreview,
    seconds: 0,
    plate,
    editRecord: null,
    toolFiles: [],
    prepared: true,
  };
}

test('partial prepare resume: completed plan with unit=null reuses kept plan without recompiling or clobbering plan.log', async () => {
  const root = tmp();
  try {
    const folder = path.join(root, 'mittens-closeup-qs', '88e5eb4d');
    const planDir = path.join(folder, 'plan');
    const spec = makeSpec(root);
    const r = makeRun(folder, spec);
    const code = { commit: '88e5eb4dc2d97789d07f07afecc590b1a5f6a994', dirty: false, diffSha256: null };
    const srcTree = 'tree-061-aaa';

    // Exact partial state from baseline-partial-mittens: plan done, empty unit-look/, unit=null.
    await writeValidPlanDir(planDir);
    fs.mkdirSync(path.join(folder, 'unit-look'), { recursive: true });
    writePrepared(folder, {
      subject: { id: spec.id, variant: null, sourceSha256: spec.source.sha256 },
      studyPins: ['pin-1', 'pin-2', 'pin-3'],
      commit: code.commit,
      srcTree,
      dirty: false,
      diffSha256: null,
      sets: [['video', '1'], ['frames', '48']],
      plan: { seconds: 93, made: '2026-12-18T00:29:02.447Z', washes: 2, strokes: 4 },
      unit: null,
      painting: null,
    });

    // Fresh process -> empty compile cache.
    const cache = createCompileCache();
    let compileCalls = 0;
    let seenLookPlan = null;
    const logs = [];
    const out = await prepareSubject({
      r,
      folder,
      level: { autoPainting: false },
      code,
      srcTree,
      sets: [['video', '1'], ['frames', '48']],
      deps: {
        compileChoice: async () => { compileCalls++; throw new Error('must not recompile existing valid plan'); },
        loadCompiledPlan: loadFromDisk,
        seedPlanCache: (run, choice, compiled) => cache.seed(compileCacheKey(run.spec, choice), compiled),
        invalidatePlanCache: (run, choice) => cache.invalidate(compileCacheKey(run.spec, choice)),
        paintLookOnce: async (_run, choice, _script, plate, _at, _edit, compiled) => {
          assert.equal(outputDirOccupied(plate), null, 'unit-look plate directory is clean before painting');
          seenLookPlan = lookPlanFor(compiled, { kind: choice.kind, smallCells: 543, fullCells: 1086 });
          assert.equal(seenLookPlan.ok, true, `kept plan must resolve cleanly: ${seenLookPlan.error}`);
          fs.mkdirSync(plate, { recursive: true });
          fs.writeFileSync(path.join(plate, 'backend.json'), JSON.stringify({ gpuStats: { steps: 4442 } }));
          return {
            ok: true,
            painted: { work: { sweeps: 4, dryings: 2 }, cells: 543, seconds: 12, backend: { backend: 'gpu', fallback: false } },
          };
        },
        oneRun: async () => { throw new Error('not L3/L4'); },
        writeWorkSheets: async () => [],
        say: (_run, msg) => logs.push(msg),
      },
    });

    assert.equal(compileCalls, 0, 'resumed prepare never calls compileChoice on a valid prepared plan');
    assert.equal(fs.readFileSync(`${planDir}.log`, 'utf8'), 'original plan log\n', 'original plan.log is preserved');
    assert.equal(seenLookPlan.planOf.file, path.join(planDir, 'final-plan.bin'));
    assert.deepEqual(seenLookPlan.planOf.paints, ['sapgreen', 'ultramarine']);
    assert.equal(out.unit.look, 6);
    assert.equal(out.unit.plan, 6);
    assert.equal(out.unit.waterSteps, 4442);
    assert.ok(logs.some(l => l.includes('the plan is already prepared')));

    // Subsequent compileChoice lookup in the same process hits the seeded cache instead of compiling into planDir.
    const defaultChoice = readChoice({ kind: 'settings', settings: {} });
    const cached = await cache.getOrCompile(
      compileCacheKey(spec, defaultChoice),
      async () => { compileCalls++; return { ok: false, error: 'should not run' }; },
      { validate: got => hasCompiledPlanFiles(got, { requireKeptPlan: true }) },
    );
    assert.equal(compileCalls, 0);
    assert.equal(cached.ok, true);
    assert.equal(cached.plate, planDir);

    // Resumed folder passes readPrepared cleanly.
    const verified = readPrepared(folder, { painting: false, command: 'npm run paint -- mittens prepare', studyPins: ['pin-1', 'pin-2', 'pin-3'], srcTree });
    assert.equal(verified.record.unit.waterSteps, 4442);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('partial prepare resume clears stale files left inside unit-look/ from an interrupted unit look', async () => {
  const root = tmp();
  try {
    const folder = path.join(root, 'mittens', '88e5eb4d');
    const planDir = path.join(folder, 'plan');
    const unitPlate = path.join(folder, 'unit-look', 'plate');
    const spec = makeSpec(root);
    const r = makeRun(folder, spec);
    const code = { commit: '88e5eb4d', dirty: false, diffSha256: null };

    await writeValidPlanDir(planDir);
    fs.mkdirSync(unitPlate, { recursive: true });
    fs.writeFileSync(path.join(unitPlate, 'code-state.json'), '{"stale":true}');
    fs.writeFileSync(path.join(folder, 'unit-look', 'plate.log'), 'interrupted mid-look\n');
    writePrepared(folder, {
      subject: { id: spec.id, variant: null, sourceSha256: spec.source.sha256 },
      studyPins: ['pin-1', 'pin-2', 'pin-3'],
      commit: code.commit,
      srcTree: 'tree-1',
      dirty: false,
      diffSha256: null,
      sets: [],
      plan: { seconds: 90, made: '2026-12-18T00:00:00.000Z', washes: 2, strokes: 4 },
      unit: null,
      painting: null,
    });

    let sawStaleFile = true;
    await prepareSubject({
      r,
      folder,
      level: { autoPainting: false },
      code,
      srcTree: 'tree-1',
      sets: [],
      deps: {
        compileChoice: async () => { throw new Error('should not recompile'); },
        loadCompiledPlan: loadFromDisk,
        seedPlanCache: () => {},
        invalidatePlanCache: () => {},
        paintLookOnce: async (_run, _choice, _script, plate) => {
          sawStaleFile = fs.existsSync(path.join(plate, 'code-state.json')) || fs.existsSync(`${plate}.log`);
          assert.equal(outputDirOccupied(plate), null);
          fs.mkdirSync(plate, { recursive: true });
          fs.writeFileSync(path.join(plate, 'backend.json'), JSON.stringify({ gpuStats: { steps: 1200 } }));
          return { ok: true, painted: { work: { sweeps: 4, dryings: 2 }, cells: 543, seconds: 8, backend: { backend: 'gpu', fallback: false } } };
        },
        oneRun: async () => {},
        writeWorkSheets: async () => [],
        say: () => {},
      },
    });
    assert.equal(sawStaleFile, false, 'stale unit-look files and logs were removed before painting');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('compileChoice cache: deduplicates in-flight compiles, evicts failures/rejections, and invalidates stale on-disk entries', async () => {
  const root = tmp();
  try {
    const cache = createCompileCache();
    const spec = makeSpec(root);
    const choice = readChoice({ kind: 'settings', settings: {} });
    const key = compileCacheKey(spec, choice);

    // 1. Failed result ({ ok: false }) is never retained in cache.
    let attempts = 0;
    const fail1 = await cache.getOrCompile(key, async () => {
      attempts++;
      return { ok: false, error: 'transient GPU worker error' };
    });
    assert.equal(fail1.ok, false);
    assert.equal(cache.has(key), false, 'failed compile is evicted');

    // 2. Rejected promise is never retained in cache.
    await assert.rejects(
      cache.getOrCompile(key, async () => {
        attempts++;
        throw new Error('spawn failed');
      }),
      /spawn failed/,
    );
    assert.equal(cache.has(key), false, 'rejected compile is evicted');

    // 3. Concurrent in-flight calls share a single compile invocation.
    const plate1 = path.join(root, 'plan-1');
    let release;
    const gate = new Promise(res => { release = res; });
    const run1 = async () => {
      attempts++;
      await gate;
      await writeValidPlanDir(plate1);
      return { ok: true, plate: plate1, planPreview: path.join(plate1, 'subject-stage-7.png') };
    };
    const pA = cache.getOrCompile(key, run1, { validate: g => hasCompiledPlanFiles(g, { requireKeptPlan: true }) });
    const pB = cache.getOrCompile(key, run1, { validate: g => hasCompiledPlanFiles(g, { requireKeptPlan: true }) });
    release();
    const [rA, rB] = await Promise.all([pA, pB]);
    assert.equal(attempts, 3, 'concurrent callers invoked compile once');
    assert.equal(rA.plate, plate1);
    assert.equal(rB.plate, plate1);

    // 4. Subsequent hit with intact disk files reuses cached result.
    const rC = await cache.getOrCompile(key, async () => { attempts++; return { ok: false }; }, { validate: g => hasCompiledPlanFiles(g, { requireKeptPlan: true }) });
    assert.equal(attempts, 3);
    assert.equal(rC.plate, plate1);

    // 5. Removing final-plan.bin invalidates the cached settled entry so the next caller recompiles.
    fs.rmSync(path.join(plate1, 'final-plan.bin'));
    const plate2 = path.join(root, 'plan-2');
    const rD = await cache.getOrCompile(
      key,
      async () => {
        attempts++;
        await writeValidPlanDir(plate2);
        return { ok: true, plate: plate2, planPreview: path.join(plate2, 'subject-stage-7.png') };
      },
      { validate: g => hasCompiledPlanFiles(g, { requireKeptPlan: true }) },
    );
    assert.equal(attempts, 4, 'missing final-plan.bin triggered a fresh compile');
    assert.equal(rD.plate, plate2);

    // 6. seed() refuses non-ok values.
    assert.equal(cache.seed('bad-key', { ok: false, error: 'nope' }), false);
    assert.equal(cache.has('bad-key'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('failure masking guards: lookPlanFor and prepareSubject surface compile errors and specific kept-plan faults', async () => {
  const root = tmp();
  try {
    // Failed compile must never be masked as "this choice has no kept plan".
    const failedCompile = { ok: false, error: 'Error: Painter output already contains files; choose a fresh --out directory' };
    const resSettings = lookPlanFor(failedCompile, { kind: 'settings', smallCells: 543, fullCells: 1086 });
    assert.equal(resSettings.ok, false);
    assert.match(resSettings.error, /Painter output already contains files/);
    assert.doesNotMatch(resSettings.error, /no kept plan/);

    const resScript = lookPlanFor(failedCompile, { kind: 'script', smallCells: 543, fullCells: 1086 });
    assert.equal(resScript.ok, false);
    assert.match(resScript.error, /Painter output already contains files/);

    // Missing, empty, or corrupt kept-plan files report the exact fault.
    const planDir = path.join(root, 'plan');
    await writeValidPlanDir(planDir);
    assert.equal(lookPlanFor({ ok: true, plate: planDir }, { kind: 'settings', smallCells: 543, fullCells: 1086 }).ok, true);

    fs.writeFileSync(path.join(planDir, 'final-plan.bin'), '');
    const emptyBin = lookPlanFor({ ok: true, plate: planDir }, { kind: 'settings', smallCells: 543, fullCells: 1086 });
    assert.equal(emptyBin.ok, false);
    assert.match(emptyBin.error, /final-plan\.bin is empty/);

    fs.rmSync(path.join(planDir, 'final-plan.bin'));
    const missingBin = lookPlanFor({ ok: true, plate: planDir }, { kind: 'settings', smallCells: 543, fullCells: 1086 });
    assert.equal(missingBin.ok, false);
    assert.match(missingBin.error, /missing final-plan\.bin/);

    fs.writeFileSync(path.join(planDir, 'final-plan.bin'), 'x');
    fs.writeFileSync(path.join(planDir, 'final-plan.json'), '{bad json');
    const badJson = lookPlanFor({ ok: true, plate: planDir }, { kind: 'settings', smallCells: 543, fullCells: 1086 });
    assert.equal(badJson.ok, false);
    assert.match(badJson.error, /final-plan\.json is unreadable/);

    fs.writeFileSync(path.join(planDir, 'final-plan.json'), JSON.stringify({ paints: null }));
    const noBoxPaints = lookPlanFor({ ok: true, plate: planDir }, { kind: 'settings', smallCells: 543, fullCells: 1086 });
    assert.equal(noBoxPaints.ok, false);
    assert.match(noBoxPaints.error, /not box paints/);

    // outputDirOccupied refuses non-empty dirs and plain files without clobbering logs.
    assert.equal(outputDirOccupied(path.join(root, 'nonexistent')), null);
    const emptyDir = path.join(root, 'empty-dir');
    fs.mkdirSync(emptyDir);
    assert.equal(outputDirOccupied(emptyDir), null);
    assert.match(outputDirOccupied(planDir), /already contains files/);
    const plainFile = path.join(root, 'not-a-dir');
    fs.writeFileSync(plainFile, 'x');
    assert.match(outputDirOccupied(plainFile), /not a directory/);

    // prepareSubject surfaces compile failure without calling paintLookOnce or masking the error.
    const folder = path.join(root, 'prep-fail');
    const spec = makeSpec(root);
    const r = makeRun(folder, spec);
    let lookCalled = false;
    await assert.rejects(
      prepareSubject({
        r,
        folder,
        level: { autoPainting: false },
        code: { commit: '88e5eb4d', dirty: false, diffSha256: null },
        srcTree: 'tree-1',
        sets: [],
        deps: {
          compileChoice: async () => ({ ok: false, error: 'simulated planner GPU failure' }),
          loadCompiledPlan: loadFromDisk,
          seedPlanCache: () => {},
          invalidatePlanCache: () => {},
          paintLookOnce: async () => { lookCalled = true; return { ok: true }; },
          oneRun: async () => {},
          writeWorkSheets: async () => [],
          say: () => {},
        },
      }),
      /simulated planner GPU failure/,
    );
    assert.equal(lookCalled, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stale or incomplete prepared plans and mismatched metadata trigger clean rebuild and invalidate downstream state', async () => {
  const root = tmp();
  try {
    // 1. inspectPreparedPlan catches every stale/incomplete file condition.
    const checkDir = path.join(root, 'inspect');
    await writeValidPlanDir(checkDir);
    assert.equal(inspectPreparedPlan(checkDir, { cells: 1086, sheetWidthMm: 282.36 }).ok, true);
    assert.match(inspectPreparedPlan(checkDir, { cells: 900, sheetWidthMm: 282.36 }).reason, /width \(1086\) does not match sheet \(900\)/);
    assert.match(inspectPreparedPlan(checkDir, { cells: 1086, sheetWidthMm: 200 }).reason, /sheetWidthMm/);

    fs.writeFileSync(path.join(checkDir, 'final-plan.json'), JSON.stringify({
      w: 1086, h: 1448, sheetWidthMm: 282.36, paints: ['sapgreen'], washes: 99, hash: 'abc',
    }));
    assert.match(inspectPreparedPlan(checkDir, { cells: 1086, sheetWidthMm: 282.36 }).reason, /washes \(99\) does not match value-plan\.json \(2\)/);

    fs.writeFileSync(path.join(checkDir, 'final-plan.json'), JSON.stringify({
      admission: { backend: 'cpu', calls: 1, strokes: 1 },
      w: 1086, h: 1448, sheetWidthMm: 282.36, paints: ['sapgreen'], washes: 2, hash: 'abc',
    }));
    assert.match(inspectPreparedPlan(checkDir, { cells: 1086, sheetWidthMm: 282.36 }).reason, /invalid GPU admission record/);

    // 2. reusablePreparedRecord rejects mismatched srcTree, sourceSha256, commit, dirty diff, non-film sets, and accepts L2->L4 film sets.
    const base = {
      subject: { id: 'm', sourceSha256: 'src1' },
      studyPins: ['a', 'b', 'c'],
      commit: 'commit1',
      srcTree: 'tree1',
      dirty: false,
      diffSha256: null,
      sets: [],
      plan: { washes: 2 },
    };
    const matchOpts = { studyPins: ['a', 'b', 'c'], srcTree: 'tree1', sourceSha256: 'src1', commit: 'commit1', dirty: false, diffSha256: null, sets: [['video', '1'], ['frames', '48']] };
    assert.equal(reusablePreparedRecord(base, matchOpts), base, 'film-only sets do not invalidate L2->L4 reuse');
    assert.deepEqual(reusablePreparedRecord(base, { ...matchOpts, srcTree: 'tree2' }), {});
    assert.deepEqual(reusablePreparedRecord(base, { ...matchOpts, sourceSha256: 'src2' }), {});
    assert.deepEqual(reusablePreparedRecord(base, { ...matchOpts, commit: 'commit2' }), {});
    assert.deepEqual(reusablePreparedRecord(base, { ...matchOpts, dirty: true, diffSha256: 'd1' }), {});
    assert.deepEqual(reusablePreparedRecord(base, { ...matchOpts, sets: [['floors', '8,4,2']] }), {});

    // 3. prepareSubject with missing final-plan.bin clears stale plan/, resets stale unit, evicts cache, and rebuilds cleanly.
    const folder = path.join(root, 'rebuild');
    const planDir = path.join(folder, 'plan');
    const spec = makeSpec(root);
    const r = makeRun(folder, spec);
    const code = { commit: '88e5eb4d', dirty: false, diffSha256: null };
    await writeValidPlanDir(planDir, { withLog: 'stale plan log\n' });
    fs.rmSync(path.join(planDir, 'final-plan.bin'));
    writePrepared(folder, {
      subject: { id: spec.id, variant: null, sourceSha256: spec.source.sha256 },
      studyPins: ['pin-1', 'pin-2', 'pin-3'],
      commit: code.commit,
      srcTree: 'tree-1',
      dirty: false,
      diffSha256: null,
      sets: [],
      plan: { seconds: 50, made: '2026-12-17T00:00:00.000Z', washes: 2, strokes: 4 },
      unit: { look: 10, plan: 10, waterSteps: 500 },
      painting: null,
    });

    const cache = createCompileCache();
    const defaultChoice = readChoice({ kind: 'settings', settings: {} });
    cache.seed(compileCacheKey(spec, defaultChoice), { ok: true, plate: planDir, planPreview: path.join(planDir, 'subject-stage-7.png') });

    let recompiled = 0;
    let paintedUnit = 0;
    const logs = [];
    const out = await prepareSubject({
      r,
      folder,
      level: { autoPainting: false },
      code,
      srcTree: 'tree-1',
      sets: [],
      deps: {
        compileChoice: async (run, _choice, _script, plate) => {
          recompiled++;
          assert.equal(outputDirOccupied(plate), null, 'stale plan/ was cleared before recompiling');
          assert.equal(fs.existsSync(`${plate}.log`), false, 'stale plan.log was cleared before recompiling');
          await writeValidPlanDir(plate, { withLog: 'fresh plan log\n' });
          return { ...(await loadFromDisk(run, plate)), seconds: 17 };
        },
        loadCompiledPlan: loadFromDisk,
        seedPlanCache: (run, choice, compiled) => cache.seed(compileCacheKey(run.spec, choice), compiled),
        invalidatePlanCache: (run, choice) => cache.invalidate(compileCacheKey(run.spec, choice)),
        paintLookOnce: async (_run, _choice, _script, plate) => {
          paintedUnit++;
          fs.mkdirSync(plate, { recursive: true });
          fs.writeFileSync(path.join(plate, 'backend.json'), JSON.stringify({ gpuStats: { steps: 2222 } }));
          return { ok: true, painted: { work: { sweeps: 4, dryings: 2 }, cells: 543, seconds: 9, backend: { backend: 'gpu', fallback: false } } };
        },
        oneRun: async () => {},
        writeWorkSheets: async () => [],
        say: (_run, msg) => logs.push(msg),
      },
    });

    assert.equal(recompiled, 1, 'incomplete plan triggered clean rebuild');
    assert.equal(paintedUnit, 1, 'stale unit was invalidated when plan rebuilt');
    assert.equal(out.plan.seconds, 17);
    assert.equal(out.unit.waterSteps, 2222);
    assert.ok(logs.some(l => l.includes('incomplete or stale: missing final-plan.bin')));
    assert.equal(readKeptPlanNote(planDir).ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('partial L4 resume: skips completed plan and unit, rebuilds failed painting, and reuses finished painting for sheets', async () => {
  const root = tmp();
  try {
    const folder = path.join(root, 'l4-resume');
    const planDir = path.join(folder, 'plan');
    const spec = makeSpec(root);
    const code = { commit: '88e5eb4d', dirty: false, diffSha256: null };

    await writeValidPlanDir(planDir);
    const paintDir = path.join(folder, 'painting');
    fs.mkdirSync(path.join(paintDir, 'plate'), { recursive: true });
    // Stale failed painting run.json -> must be rebuilt.
    fs.writeFileSync(path.join(paintDir, 'run.json'), JSON.stringify({ mode: 'paint', failure: 'GPU lost' }));
    assert.equal(isPreparedPaintingReady({ seconds: 10 }, paintDir), false);
    assert.equal(isPreparedUnitReady({ look: 6, plan: 6, waterSteps: 4442 }, folder), true);
    assert.equal(isPreparedUnitReady({ look: 6, plan: 6 }, folder), false);

    writePrepared(folder, {
      subject: { id: spec.id, variant: null, sourceSha256: spec.source.sha256 },
      studyPins: ['pin-1', 'pin-2', 'pin-3'],
      commit: code.commit,
      srcTree: 'tree-1',
      dirty: false,
      diffSha256: null,
      sets: [['video', '1'], ['frames', '48']],
      plan: { seconds: 90, made: '2026-12-18T00:00:00.000Z', washes: 2, strokes: 4 },
      unit: { look: 6, plan: 6, waterSteps: 4442 },
      painting: { seconds: 10 },
    });

    let oneRunCalls = 0;
    let sheetCalls = 0;
    const r1 = makeRun(folder, spec);
    await prepareSubject({
      r: r1,
      folder,
      level: { autoPainting: true },
      code,
      srcTree: 'tree-1',
      sets: [['video', '1'], ['frames', '48']],
      deps: {
        compileChoice: async () => { throw new Error('plan already prepared'); },
        loadCompiledPlan: loadFromDisk,
        seedPlanCache: () => {},
        invalidatePlanCache: () => {},
        paintLookOnce: async () => { throw new Error('unit already prepared'); },
        oneRun: async run => {
          oneRunCalls++;
          assert.equal(fs.existsSync(run.record.out), false, 'stale failed painting/ cleared before repainting');
          const plate = path.join(run.record.out, 'plate');
          fs.mkdirSync(plate, { recursive: true });
          fs.writeFileSync(path.join(plate, 'painting.png'), 'png');
          fs.writeFileSync(path.join(plate, 'value-plan.json'), '{}');
          fs.writeFileSync(path.join(run.record.out, 'run.json'), JSON.stringify({ mode: 'paint', failure: null }));
          run.record.seconds = 42;
          run.record.results = { backend: { backend: 'gpu', fallback: false } };
        },
        writeWorkSheets: async (_runDir, toDir) => {
          sheetCalls++;
          fs.mkdirSync(toDir, { recursive: true });
          return Object.values(SHEET_FILES).map(name => {
            const from = path.join(toDir, name);
            fs.writeFileSync(from, 'jpg');
            return { from, name };
          });
        },
        say: () => {},
      },
    });
    assert.equal(oneRunCalls, 1);
    assert.equal(sheetCalls, 1);
    assert.equal(isPreparedPaintingReady({ seconds: 42 }, paintDir), true);

    // Resuming again reuses plan, unit, AND finished painting (0 oneRun calls).
    const r2 = makeRun(folder, spec);
    await prepareSubject({
      r: r2,
      folder,
      level: { autoPainting: true },
      code,
      srcTree: 'tree-1',
      sets: [['video', '1'], ['frames', '48']],
      deps: {
        compileChoice: async () => { throw new Error('plan already prepared'); },
        loadCompiledPlan: loadFromDisk,
        seedPlanCache: () => {},
        invalidatePlanCache: () => {},
        paintLookOnce: async () => { throw new Error('unit already prepared'); },
        oneRun: async () => { oneRunCalls++; },
        writeWorkSheets: async (_runDir, toDir) => {
          sheetCalls++;
          return Object.values(SHEET_FILES).map(name => ({ from: path.join(toDir, name), name }));
        },
        say: () => {},
      },
    });
    assert.equal(oneRunCalls, 1, 'finished painting is reused on resume');
    assert.equal(sheetCalls, 2);

    // clearPlanOutput removes folder and sidecar files cleanly.
    const dummy = path.join(root, 'dummy-plan');
    fs.mkdirSync(dummy);
    fs.writeFileSync(path.join(dummy, 'a.txt'), '1');
    fs.writeFileSync(`${dummy}.log`, 'log');
    fs.writeFileSync(`${dummy}.script.json`, '{}');
    fs.writeFileSync(`${dummy}.plan-edit.json`, '{}');
    clearPlanOutput(dummy);
    assert.equal(fs.existsSync(dummy), false);
    assert.equal(fs.existsSync(`${dummy}.log`), false);
    assert.equal(fs.existsSync(`${dummy}.script.json`), false);
    assert.equal(fs.existsSync(`${dummy}.plan-edit.json`), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('harness CLI loads cleanly after prepare-plan integration', () => {
  const out = execFileSync(process.execPath, [path.join(HERE, 'cli.mjs'), '--help'], { encoding: 'utf8' });
  assert.match(out, /prepare/);
});
