import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const worker = await readFile(new URL('../../demos/lab/worker.js', import.meta.url), 'utf8');
const configure = worker.slice(worker.indexOf('async function configure('), worker.indexOf('function onCanvas('))
  .replace("import('./media/gpu/stepfull.js')", 'loadShaders()');

test('Lab announces capabilities without waiting for compilation and ignores a superseded device', async () => {
  const devices = [], caps = [], jobs = [], compiled = [];
  const ctx = vm.createContext({
    openDevice: async () => {
      const device = { lost:new Promise(() => {}) };
      devices.push(device);
      return { device, name:'test' };
    },
    loadLive: async () => {},
    postMessage: m => caps.push(m.webgpu),
    loadShaders: () => new Promise(resolve => jobs.push(resolve)),
  });
  vm.runInContext('let device, physName, physReason; ' + configure, ctx);
  await ctx.configure({});
  await ctx.configure({});
  assert.deepEqual(caps, [true, true]);
  assert.equal(jobs.length, 2);
  for (const resolve of jobs) resolve({ precompilePipelines: (d, opts) => compiled.push([d, opts.lazy]) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(compiled, [[devices[1],true]]);
  await ctx.configure({ noWebgpu:true });
  assert.equal(caps.at(-1), false);
  assert.equal(jobs.length, 2);
});

test('the first quick dry can wait for outstanding shaders without blocking initial setup', async t => {
  const { precompilePipelines } = await import('../../src/physics/gpu/stepfull.mjs');
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'GPUShaderStage');
  if (!saved) {
    globalThis.GPUShaderStage = { COMPUTE: 4 };
    t.after(() => { delete globalThis.GPUShaderStage; });
  }
  const pending = Promise.withResolvers();
  let builds = 0;
  const device = {
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipelineAsync: async ({compute}) => {
      if (compute.entryPoint === 'lv_boxes' && compute.constants?.LVLIGHT) {
        builds++;
        await pending.promise;
      }
      return {};
    },
  };
  const base = await precompilePipelines(device);
  let done = false;
  const drying = precompilePipelines(device, {waitForExtras:true}).then(value => { done = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(builds, 1);
  assert.equal(done, false);
  pending.resolve();
  assert.equal(await drying, base);
  assert.equal(builds, 1);
});
