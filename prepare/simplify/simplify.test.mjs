import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { segPythonFor } from '../../harness/run.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const python = segPythonFor(root);

test('study simplifier synthetic unit tests pass (gradient, 3px dot accent, dE 20 separation, ramps, nesting, determinism)', () => {
  assert.ok(fs.existsSync(python), `the segmentation Python environment is missing (${python}); run npm run doctor`);
  const r = spawnSync(python, ['-B', 'prepare/simplify/test_simplify.py'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stderr, /\bOK\b/);
});
