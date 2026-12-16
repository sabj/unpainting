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
