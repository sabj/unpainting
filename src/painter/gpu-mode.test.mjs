import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { painterGpuMode } from './gpu-mode.mjs';

const root = new URL('../..', import.meta.url).pathname;

test('on, auto and no --gpu all paint on the GPU; auto never means the CPU', () => {
  for (const v of [undefined, 'on', 'auto']) assert.equal(painterGpuMode(v), 'on');
  assert.equal(painterGpuMode('auto', { valuePreviewOnly: true }), 'on');
});

test('off or cpu is refused for any run that paints, with what to do instead', () => {
  for (const v of ['off', 'cpu']) {
    assert.throws(() => painterGpuMode(v), new RegExp(`--gpu ${v}: there is no CPU painter.*GPU only.*Leave out --gpu, or pass --gpu on`));
    // the plan run that goes on to lay the drawing paints, so it is refused too
    assert.throws(() => painterGpuMode(v, { valuePreviewOnly: true, phaseExit: 'drawing-phases-dry' }), /no CPU painter/);
  }
  assert.throws(() => painterGpuMode('metal'), /--gpu takes on or auto/);
});

test('off is taken by the plan alone (--valuepreviewonly 1), which paints nothing', () => {
  assert.equal(painterGpuMode('off', { valuePreviewOnly: true }), 'off');
  assert.equal(painterGpuMode('cpu', { valuePreviewOnly: true, phaseExit: 'palette' }), 'off');
});

// the painter itself: it stops on the option, before it reads its image or opens a GPU
for (const v of ['off', 'cpu']) test(`paint-plate --gpu ${v} stops with guidance`, () => {
  const r = spawnSync(process.execPath, ['src/painter/paint-plate.mjs', '--image', 'examples/targets/sargent-a-tramp.jpg', '--width', '16', '--gpu', v, '--allowdirty', '1', '--out', '/nonexistent/unpainting-gpu-mode'], { cwd: root, encoding: 'utf8', timeout: 120000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(`--gpu ${v}: there is no CPU painter`));
  assert.doesNotMatch(r.stdout, /sheet backend: cpu/);
});

test('paint-plate with no GPU stops before painting', () => {
  const r = spawnSync(process.execPath, ['src/painter/paint-plate.mjs', '--image', 'examples/targets/sargent-a-tramp.jpg', '--width', '16', '--allowdirty', '1', '--out', '/nonexistent/unpainting-gpu-mode'], { cwd: root, encoding: 'utf8', timeout: 120000, env: { ...process.env, DAWN_FLAGS: 'adapter=no-such-adapter-unpainting-test' } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--gpu on but the auxiliary GPU device is unavailable/);
  assert.doesNotMatch(r.stdout, /sheet backend: cpu/);
});
