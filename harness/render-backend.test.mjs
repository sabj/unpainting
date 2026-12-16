import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backendHere, declaredBackend, refusedBackend, runBackend, paintedOn, gpuOf } from './render-backend.mjs';

test('a run is refused when the declared render backend is not the one it would paint on', () => {
  assert.equal(refusedBackend({}), null, 'nothing declared: nothing refused');
  assert.equal(refusedBackend({ UNPAINT_RENDER_BACKEND: 'local' }), null);
  assert.match(refusedBackend({ UNPAINT_RENDER_BACKEND: 'local', UNPAINT_VM_ID: 'vm-1' }), /this Mac.*cloud VM vm-1.*not started/);
  assert.match(refusedBackend({ UNPAINT_RENDER_BACKEND: 'vm' }), /UNPAINT_VM_ID is not set/);
  assert.equal(refusedBackend({ UNPAINT_RENDER_BACKEND: 'vm', UNPAINT_VM_ID: 'vm-2' }), null, '"vm" is any VM');
  assert.equal(refusedBackend({ UNPAINT_RENDER_BACKEND: 'vm:vm-2', UNPAINT_VM_ID: 'vm-2' }), null);
  assert.match(refusedBackend({ UNPAINT_RENDER_BACKEND: 'vm:vm-2', UNPAINT_VM_ID: 'vm-3' }), /vm-2.*vm-3/);
  assert.throws(() => declaredBackend({ UNPAINT_RENDER_BACKEND: 'gpu' }), /local", "vm" or "vm:<id>"/);
  assert.deepEqual(backendHere({ UNPAINT_VM_ID: 'x' }), { kind: 'vm', vmId: 'x' });
});

test('every look and the final say where they were painted, with the GPU backend.json names; a painting elsewhere than declared is a difference', () => {
  const plate = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-'));
  fs.writeFileSync(path.join(plate, 'backend.json'), JSON.stringify({ adapter: 'webgpu (Dawn)', adapterEvidence: { adapterInfo: { vendor: 'apple', architecture: 'metal-3', device: 'apple-m5-max' } } }));
  try {
    assert.deepEqual(gpuOf(plate), { vendor: 'apple', architecture: 'metal-3', device: 'apple-m5-max', api: 'metal', adapter: 'webgpu (Dawn)' });
    const local = { mode: 'local', worker: 'this Mac', workerKind: 'local' }, vm = { mode: 'vm', worker: 'vm-9', workerKind: 'vm' };
    const one = runBackend({ env: { UNPAINT_RENDER_BACKEND: 'local' }, looks: [{ look: 1, painted: { render: local, plate } }], final: paintedOn(local, plate) });
    assert.equal(one.uniform, true); assert.deepEqual(one.differs, []); assert.equal(one.looks[0].gpu.api, 'metal');
    const mixed = runBackend({ env: { UNPAINT_RENDER_BACKEND: 'local' }, looks: [{ look: 1, painted: { render: local } }, { look: 2, painted: { render: vm } }], final: paintedOn(local) });
    assert.equal(mixed.uniform, false); assert.deepEqual(mixed.differs, ['look 2 on the cloud VM vm-9']);
  } finally { fs.rmSync(plate, { recursive: true, force: true }); }
});
