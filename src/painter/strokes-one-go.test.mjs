import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readJSONLines } from './stroke-composition.mjs';
import { getAuxGpuDevice, destroyAuxGpuDevice } from '../physics/gpu/aux-device.mjs';
import { gpuSlot } from '../../scripts/gpu-test-slot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Water creeps past a broad brush. Each stroke of a passage used to have its own paper checked, so one that met the last
// one's water had the sheet dried for it and lay over it as a second coat: Sonnet 5.6's cat has such a patch on its chest.
const strokes = [14, 24, 34, 45].map(at => ({ points: [[12, at, .3], [40, at, .85], [80, at, .85], [104, at, .3]] }));
const script = {
  format: 'painting-script 2', sheet: { widthMm: 116, heightMm: 58 }, palette: ['sienna', 'ochre', 'rawsienna'], brushes: { r12: { shape: 'round', widthMm: 12 } },
  passages: [{ id: 'chest', stage: 1, kind: 'strokes', brush: 'r12', paint: { pigments: { sienna: 1.1, ochre: 2, rawsienna: .9 }, dilution: 'pale', swatch: '#f0d2ad' }, edges: 'found', paper: 'dry', handling: { load: 'loaded', speed: 'medium', hold: 'upright' }, strokes }],
};

test('through the painter: the paper under a set of strokes is checked once, before the first', { timeout: 960000 }, async t => {
  const found = await getAuxGpuDevice('on').catch(e => { if (process.env.GPU_REQUIRED === '1') throw e; return null; }), info = found?.adapter?.info ?? {};
  const hardware = found && !(found.adapter?.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test(`${info.vendor} ${info.architecture} ${info.description}`));
  await destroyAuxGpuDevice?.();
  if (!hardware) { if (process.env.GPU_REQUIRED === '1') assert.fail('GPU_REQUIRED=1 but no hardware WebGPU adapter'); return t.skip('no hardware WebGPU adapter'); }
  if (!await gpuSlot(t)) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strokes-one-go-')), W = 116 * 4, H = 58 * 4, out = path.join(tmp, 'out');
  try {
    const image = path.join(tmp, 'ref.png'), file = path.join(tmp, 'script.json');
    await sharp({ create: { width: W, height: H, channels: 3, background: { r: 248, g: 229, b: 206 } } }).png().toFile(image); fs.writeFileSync(file, JSON.stringify(script));
    execFileSync(process.execPath, [path.join(ROOT, 'src/painter/paint-plate.mjs'), '--image', image, '--washplan', `script:${file}`, '--paints', 'sienna,ochre,rawsienna', '--paintsextend', '0', '--mode', 'full',
      '--width', String(W), '--sheetmm', '116', '--drawing', 'none', '--segments', 'off', '--video', '0', '--frames', '4', '--runcache', '0', '--allowdirty', '1', '--seed', '0', '--gpu', 'on', '--out', out], { cwd: ROOT, stdio: 'pipe', timeout: 330000 });
    const seen = await readJSONLines(path.join(out, 'value-commands.jsonl.gz'), q => q.kind === 'pigment' ? { checked: q.paper?.cells ?? 0, touches: q.primary.cells } : q.kind === 'hard-edge-wait' ? 'dried' : null);
    assert.equal(seen.length, 4, JSON.stringify(seen));
    assert.ok(seen[0].checked > 2 * seen[0].touches, `the first stroke's check covers the whole passage: ${JSON.stringify(seen)}`);
    assert.deepEqual(seen.slice(1).map(q => q.checked), [0, 0, 0], 'and no later stroke is held');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
