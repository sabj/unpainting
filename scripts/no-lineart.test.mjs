import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const PATTERN = 'lineart|line-art|controlnet[-_]aux|informative[-_ ]drawings|sk_model2?\\.pth|work/line-models|PAINTER_LINES_MODELS|lllyasviel';
// this file and the doctor test name the pattern to check its absence; the paper abstracts are an unused list kept as history
const ALLOWED = new Set(['scripts/no-lineart.test.mjs', 'src/planner/config/doctor.test.mjs', 'scripts/readme/reading-thumb-papers.json']);

test('the lineart extractors are gone', () => {
  for (const f of ['prepare/vision/lines.py', 'prepare/vision/sketch-map.py']) assert.equal(fs.existsSync(path.join(root, f)), false, f);
});

test('no tracked file names a lineart model, its package or its weights', t => {
  let out = '';
  try { out = execFileSync('git', ['grep', '-I', '-n', '-i', '-E', PATTERN], { cwd: root, encoding: 'utf8' }); }
  catch (e) { if (e.status === 1) out = ''; else { t.skip(`git grep unavailable: ${e.message}`); return; } }
  const hits = out.split('\n').filter(Boolean).filter(l => !ALLOWED.has(l.slice(0, l.indexOf(':'))));
  assert.deepEqual(hits, []);
});

test('the line tools take no line map: setup installs no model packages and sketch-lines.py has no --model or --map', () => {
  assert.doesNotMatch(read('prepare/setup-lines.sh'), /torch|onnxruntime/);
  assert.doesNotMatch(read('requirements.txt'), /onnxruntime/);
  const sketch = read('prepare/vision/sketch-lines.py');
  assert.doesNotMatch(sketch, /add_argument\('--(model|map)'/);
  assert.doesNotMatch(sketch, /^from lines import|^import lines\b/m);
  for (const f of ['prepare/vision/trace-drawing.py', 'prepare/vision/residual_lines.py']) assert.doesNotMatch(read(f), /^from lines import/m, f);
});
