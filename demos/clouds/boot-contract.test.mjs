// The painting worker's boot contract (worker.js engine() and openDevice()): every name it takes from the generated
// engine modules (demos/lab/media, made by scripts/lab/sync-site-media.mjs) exists, and the shader precompiles it
// starts on a new device (the sheet's pipelines, the section brush's at each sheet size) run and give WGSL that parses.
// A missing export here leaves openDevice() throwing inside its try: the page then says there is no WebGPU and shows
// recorded skies only. No GPU: a stub device records the shaders; Dawn's null backend, when there is one, only parses them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const HERE = new URL('./', import.meta.url), WORKER = fs.readFileSync(new URL('worker.js', HERE), 'utf8');
const names = list => list.split(',').map(s => s.trim().split(/\s*:\s*/)[0]).filter(Boolean);

// engine(): Promise.all([import(a), import(b), ...]).then(([paint, { x, y }, { z }, ...]) => ...)
function engineContract() {
  const m = WORKER.match(/const engine = \(\) => \(engineModules \?\?= Promise\.all\(\[([^\]]*)\]\)\s*\.then\(\(\[([^\]]*)\]\)/);
  assert.ok(m, 'worker.js engine() has the shape this test reads');
  const files = [...m[1].matchAll(/import\('([^']+)'\)/g)].map(x => x[1]);
  const params = [...m[2].matchAll(/(\w+)|\{([^}]*)\}/g)].map(x => (x[1] ? null : names(x[2])));
  assert.equal(params.length, files.length, 'one parameter for each engine module');
  return files.map((file, j) => ({ file, take: params[j] }));
}
// every name the worker destructures from engine()'s result
function engineNames() {
  const out = new Set();
  for (const x of WORKER.matchAll(/const \{([^}]*)\}\s*=\s*await engine\(\)/g)) names(x[1]).forEach(n => out.add(n));
  for (const x of WORKER.matchAll(/engine\(\)\]\)\.then\(\(\[([^\]]*)\]\)/g)) for (const g of x[1].matchAll(/\{([^}]*)\}/g)) names(g[1]).forEach(n => out.add(n));
  // the engine object passed on whole: E.name, and a helper's destructured parameter
  for (const x of WORKER.matchAll(/\bE\.(\w+)/g)) out.add(x[1]);
  for (const x of WORKER.matchAll(/function precompileBrush\(device, cell, \{([^}]*)\}\)/g)) names(x[1]).forEach(n => out.add(n));
  return [...out];
}

async function load() {
  const webgpu = await import('webgpu'); Object.assign(globalThis, webgpu.globals);
  const mods = [];
  for (const { file, take } of engineContract()) {
    const url = new URL(file, HERE);
    assert.ok(fs.existsSync(url), `${file} is missing: run node scripts/lab/sync-site-media.mjs`);
    mods.push({ file, take, mod: await import(url.href) });
  }
  return { webgpu, mods };
}

// a device that records the shaders asked for and compiles nothing
function stubDevice() {
  const codes = [];
  const limits = { maxStorageBuffersPerShaderStage: 14, maxStorageBufferBindingSize: 2 ** 31, maxBufferSize: 2 ** 31, maxComputeWorkgroupsPerDimension: 65535, maxComputeWorkgroupStorageSize: 32768 };
  return { codes, limits, createShaderModule: ({ code }) => (codes.push(code), { code }), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createComputePipeline: () => ({}), createComputePipelineAsync: async () => ({}), createBuffer: () => ({ destroy() {} }), queue: { writeBuffer() {}, submit() {} } };
}
// Dawn's instance, adapter and device stay reachable and alive to the end: freed out of order at exit, Dawn can crash
const KEEP = [];
async function parses(webgpu, t, codes) {
  const gpu = webgpu.create(['backend=null']), adapter = await gpu.requestAdapter();
  if (!adapter) { t.diagnostic('no Dawn null backend: WGSL not parsed'); return; }
  const device = await adapter.requestDevice();
  KEEP.push(gpu, adapter, device);
  {
    for (const code of codes) {
      const info = await device.createShaderModule({ code }).getCompilationInfo(), errors = info.messages.filter(x => x.type === 'error');
      assert.deepEqual(errors.map(x => `${x.lineNum}:${x.linePos} ${x.message}`), [], 'the WGSL parses');
      t.diagnostic(`parsed ${code.length} chars of WGSL`);
    }
  }
}

test('every name the painting worker takes from the generated engine modules exists', async () => {
  const { mods } = await load(), all = {};
  for (const { file, take, mod } of mods) {
    if (take) for (const name of take) assert.notEqual(mod[name], undefined, `${file} exports ${name}`);
    Object.assign(all, take ? Object.fromEntries(take.map(n => [n, mod[n]])) : mod);
  }
  for (const name of engineNames()) assert.notEqual(all[name], undefined, `engine() gives ${name}`);
  assert.equal(typeof all.precompilePipelines, 'function');
  assert.equal(typeof all.SectionBrushGpu?.precompile, 'function');
  assert.match(all.PRELUDE, /struct U \{/);
});

test('the boot precompiles run: the sheet\'s pipelines and the section brush at the fast and live sheet sizes', async t => {
  const { webgpu, mods } = await load(), all = {};
  for (const { take, mod } of mods) Object.assign(all, take ? Object.fromEntries(take.map(n => [n, mod[n]])) : mod);
  const { precompilePipelines, SectionBrushGpu, PRELUDE, strokePlanBudget, planMiB, cloudPaperRecipe } = all;
  const device = stubDevice();
  await precompilePipelines(device, { fixedBed: false, lazy: true });
  assert.ok(device.codes.length >= 1, 'the sheet asked for its shader');
  const words = new Set();
  for (const cell of [0.25, 0.18]) {
    const { w, h } = cloudPaperRecipe(cell), cells = w * h, budget = strokePlanBudget(planMiB(undefined, cells), cells, device.limits).words;
    words.add(budget);
    await SectionBrushGpu.precompile(device, PRELUDE, budget);
  }
  const brush = device.codes.filter(c => /const SB = \d+u;/.test(c));
  assert.equal(brush.length, words.size, 'one section-brush shader for each plan size');
  for (const c of brush) assert.ok(c.startsWith(PRELUDE), 'the section brush is compiled over the sheet\'s prelude');
  await parses(webgpu, t, device.codes);
});
