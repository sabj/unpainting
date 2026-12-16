import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backendLine, assertSameBackend } from './backend-record.mjs';
import { attachGpu } from './link.mjs';
import { createSheet, DEFAULTS as SHEET_DEFAULTS } from '../sheet.mjs';
// the GPU sheet has no pinned-edge feed (src/physics/edge-feed.mjs) and refuses one; these tests run both sheets without it
const DEFAULTS = { ...SHEET_DEFAULTS, edgeEvap: 0 };
import { makePaper } from '../paper.mjs';

const GPU = { mode: 'auto', backend: 'gpu', fallback: false, adapter: 'webgpu (Dawn)', adapterEvidence: { adapterInfo: { vendor: 'apple', architecture: 'metal-3', device: '', description: 'Apple M4' } } };
const FALLBACK = { mode: 'auto', backend: 'cpu', fallback: true, reason: 'no WebGPU adapter (no suitable backends found)' };
const OFF = { mode: 'off', backend: 'cpu', fallback: false, reason: '--gpu off' };

function run(info) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-'));
  if (info) fs.writeFileSync(path.join(dir, 'backend.json'), JSON.stringify(info));
  return dir;
}

test('one summary line names the backend, the adapter and any fallback', () => {
  assert.equal(backendLine(GPU), 'sheet backend: gpu (webgpu (Dawn), apple metal-3 Apple M4; --gpu auto)');
  assert.equal(backendLine(FALLBACK), 'sheet backend: cpu, FALLBACK from --gpu auto: no WebGPU adapter (no suitable backends found)');
  assert.equal(backendLine(OFF), 'sheet backend: cpu (--gpu off)');
});

test('runs on different backends are refused unless the check is a deliberate parity check', () => {
  const g = run(GPU), c = run(FALLBACK), g2 = run(GPU), none = run(null), warnings = [];
  assert.equal(assertSameBackend([g, g2]), true);
  assert.throws(() => assertSameBackend([g, c]), /refusing to compare: the runs used different sheet backends .*FALLBACK/);
  assert.throws(() => assertSameBackend([run({ ...GPU, adapterEvidence: { adapterInfo: { vendor: 'nvidia', description: 'NVIDIA L40S' } } }), g]), /different sheet backends/);
  assert.equal(assertSameBackend([g, c], { allowMixed: true, log: m => warnings.push(m) }), false);
  assert.equal(assertSameBackend([g, none], { log: m => warnings.push(m) }), true);
  assert.equal(warnings.length, 2);
  assert.match(warnings[1], /no backend\.json/);
});

// A deliberately unavailable backend exercises the failure path without painting.
test('auto cannot silently replace a missing GPU with a CPU sheet', () => {
  const prior = process.env.DAWN_FLAGS;
  process.env.DAWN_FLAGS = 'backend=d3d12';
  try {
    const sheet = createSheet(makePaper(8, 8, { seed: 1 }), [{ K: [.35, .49, .66], S: [.06, .025, .014] }]);
    assert.throws(() => attachGpu(sheet, DEFAULTS, { mode: 'auto', log() {} }), /GPU sheet is unavailable.*nothing is painted on the CPU/);
    assert.equal(sheet._gpu, undefined);
    assert.equal(attachGpu(sheet, DEFAULTS, { mode: 'off' }).fallback, false);
  } finally { if (prior === undefined) delete process.env.DAWN_FLAGS; else process.env.DAWN_FLAGS = prior; }
});
