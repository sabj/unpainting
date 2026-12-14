import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gridCells, cellArgs, cellName, cellState, takeLock, dropLock, pruneLookPaints } from './rebench.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rebench-'));

test('the grid: Auto once a picture, every model at L1 to L4, each level run as the benchmark runs it', () => {
  const cells = gridCells({ models: ['opus-m', 'neon-m'], pictures: ['mittens-closeup-qs', 'white-ships-1488-qs'] });
  assert.equal(cells.length, 2 + 2 * 4 * 2);
  assert.equal(cellName(cells[0]), 'mittens--auto--Auto');
  assert.equal(cellName(cells.at(-1)), 'ships--neon-m--L4');
  assert.deepEqual(cellArgs(cells[0], '/w').slice(1), ['mittens-closeup-qs', 'paint', '--author', 'auto', '--jobs', '1', '--out', '/w']);
  const l2 = cells.find(c => c.level === 'L2'), l4 = cells.find(c => c.level === 'L4');
  assert.ok(cellArgs(l2, '/w').join(' ').includes('--level L2 --work rounds'));
  assert.ok(cellArgs(l4, '/w').join(' ').includes('--level L4 --work session'));
  assert.throws(() => gridCells({ models: ['nobody'], pictures: ['x'] }), /not in harness\/authors.json/);
});

test('a cell lock is held against a second driver, and taken over when its process is gone', () => {
  const out = tmp(), c = { picture: 'mittens-closeup-qs', author: 'opus-m', level: 'L4' };
  try {
    assert.equal(takeLock(out, c), true);
    assert.equal(takeLock(out, c), false, 'held by a live process');
    fs.writeFileSync(path.join(out, '_locks', cellName(c), 'owner.json'), JSON.stringify({ pid: 999999, host: os.hostname() }));
    assert.equal(takeLock(out, c), true, 'a dead owner\'s lock is taken over');
    dropLock(out, c); assert.ok(!fs.existsSync(path.join(out, '_locks', cellName(c))));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('pruning keeps each look\'s painting.png (Studio reads it) and backend.json, and frees the rest', () => {
  const run = tmp(), lp = path.join(run, 'author', 'look-paints', '1-1');
  try {
    fs.mkdirSync(path.join(lp, 'native-operations'), { recursive: true });
    for (const f of ['painting.png', 'backend.json', 'f0001.jpg', 'passage-delivery.jsonl']) fs.writeFileSync(path.join(lp, f), 'x'.repeat(100));
    fs.writeFileSync(path.join(lp, 'native-operations', 'a.bin'), 'y'.repeat(50));
    fs.writeFileSync(path.join(run, 'author', 'look-paints', '1-1.log'), 'log');
    assert.equal(pruneLookPaints(run), 250);
    assert.deepEqual(fs.readdirSync(lp).sort(), ['backend.json', 'painting.png']);
    assert.ok(fs.existsSync(path.join(run, 'author', 'look-paints', '1-1.log')));
  } finally { fs.rmSync(run, { recursive: true, force: true }); }
});

test('the driver paints each cell once, moves a machine failure aside and paints it again, prunes a clean run, and goes on from disk', () => {
  const out = tmp(), fake = path.join(out, 'fake-cli.mjs');
  // a stand-in for harness/cli.mjs: writes a run into --out; the first try of turner fails on the machine
  fs.writeFileSync(fake, `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2), out = a[a.indexOf('--out') + 1], pic = a[0];
const mark = path.join(${JSON.stringify(out)}, 'seen-' + pic); const first = !fs.existsSync(mark); fs.writeFileSync(mark, 'x');
fs.mkdirSync(path.join(out, 'plate'), { recursive: true }); fs.mkdirSync(path.join(out, 'author', 'look-paints', '1-1'), { recursive: true });
fs.writeFileSync(path.join(out, 'author', 'look-paints', '1-1', 'f0001.jpg'), 'frame'); fs.writeFileSync(path.join(out, 'author', 'look-paints', '1-1', 'painting.png'), 'p');
const env = process.env.UNPAINT_VM_ID + ':' + process.env.UNPAINT_RENDER_BACKEND;
fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify({ env, author: { session: { ended: 'done', exit: 0, toolCallsTotal: 3, looks: [{}], submitted: {}, ...(pic.startsWith('turner') && first ? { budgetReached: { what: 'the safety stop (180 elapsed minutes)', safetyStop: true } } : {}) } }, results: { painting: 'x', backend: { backend: 'gpu', fallback: false } } }));`);
  const drive = () => execFileSync(process.execPath, [path.join(HERE, 'rebench.mjs'), '--out', out, '--vms', 'vm-a', '--per-vm', '2', '--skip-vm-check', '--models', 'opus-m', '--levels', 'L4', '--pictures', 'mittens-closeup-qs,turner-esseillon-qs'], { env: { ...process.env, UNPAINT_REBENCH_CLI: fake }, encoding: 'utf8' });
  try {
    drive();
    for (const p of ['mittens', 'turner']) {
      const run = JSON.parse(fs.readFileSync(path.join(out, `${p}--opus-m--L4`, 'run.json'), 'utf8'));
      assert.equal(run.env, 'vm-a:vm', 'painted on the lane\'s VM, the backend declared');
      assert.equal(run.runStatus.status, 'clean');
      assert.deepEqual(fs.readdirSync(path.join(out, `${p}--opus-m--L4`, 'author', 'look-paints', '1-1')), ['painting.png'], 'pruned');
    }
    assert.equal(fs.readdirSync(path.join(out, '_failed')).filter(f => f.startsWith('turner--opus-m--L4--')).length, 1, 'the machine failure is kept aside');
    assert.equal(cellState(out, { picture: 'turner-esseillon-qs', author: 'opus-m', level: 'L4' }).state, 'done');
    const log = drive();
    assert.match(log, /2 of 2 cells done/); assert.doesNotMatch(log, /START/, 'nothing is painted twice');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
