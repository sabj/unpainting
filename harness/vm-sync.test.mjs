import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, readSetup, setupFault } from './vm-sync.mjs';

test('vm-sync arguments: VMs apart or comma-joined, a set or named pictures; no VM is refused', () => {
  assert.deepEqual(parseArgs(['a,b', 'c']), { vms: ['a', 'b', 'c'], set: 'extended', ids: null });
  assert.deepEqual(parseArgs(['root@pod', '--set', 'core']).set, 'core');
  assert.deepEqual(parseArgs(['v', '--ids', 'x-qs,y-qs']).ids, ['x-qs', 'y-qs']);
  assert.throws(() => parseArgs(['--set', 'core']), /vm-sync\.mjs VM/);
  assert.throws(() => parseArgs(['v', '--fast']), /unknown option --fast/);
});

test('a VM is ready only with this checkout\'s clean src/ tree and an NVIDIA adapter', () => {
  const ok = readSetup('added 200 packages\nSRCTREE=abc123 DIRTY=0\nADAPTER: nvidia NVIDIA H100 80GB Vulkan\n');
  assert.deepEqual(ok, { srcTree: 'abc123', dirty: 0, adapter: 'nvidia NVIDIA H100 80GB Vulkan' });
  assert.equal(setupFault(ok, 'abc123'), null);
  assert.match(setupFault(ok, 'def456'), /src\/ tree is abc123, not def456/);
  assert.match(setupFault(readSetup('SRCTREE=abc123 DIRTY=2\nADAPTER: nvidia X\n'), 'abc123'), /with changes/);
  assert.match(setupFault(readSetup('SRCTREE=abc123 DIRTY=0\nADAPTER: mesa llvmpipe (LLVM 15)\n'), 'abc123'), /llvmpipe.*not an NVIDIA GPU/);
  assert.match(setupFault(readSetup('tar: code.tgz: Cannot open\n'), 'abc123'), /src\/ tree is unknown/);
});
