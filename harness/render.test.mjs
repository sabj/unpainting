import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSetting, paintHere, renderer } from './render.mjs';

test('the render setting is local by default and rejects removed pool/unknown values', () => {
  assert.equal(renderSetting({}), 'local');
  assert.equal(renderSetting({ UNPAINT_RENDER: 'local' }), 'local');
  assert.throws(() => renderSetting({ UNPAINT_RENDER: 'pool' }), /local rendering only/);
  assert.throws(() => renderSetting({ UNPAINT_RENDER: 'cloud' }), /local rendering only/);
});

test('local: paintHere and renderer().plan() run locally', async () => {
  const seen = [];
  const got = await paintHere({ cmd: 'node', args: ['--out', '/o'] }, { cwd: '/c', logFile: '/l', onLine: null }, async (c, o) => { seen.push([c.args, o]); return { exit: 0, signal: null, seconds: 3 }; });
  assert.deepEqual(got, { done: { exit: 0, signal: null, seconds: 3 }, stopped: null, endedEarly: false });
  assert.deepEqual(seen[0][0], ['--out', '/o']);
  const r = renderer({}, { root: '/r', codeState: () => ({ commit: 'a', dirty: true }), run: async c => ({ exit: 0, signal: null, seconds: 2, args: c.args }) });
  assert.equal(r.pool, false);
  assert.equal(r.register(3), null);
  const plan = await r.plan({ cmd: 'node', args: ['--valuepreviewonly', '1', '--out', '/x/plate'] }, { cwd: '/c', logFile: '/l' });
  assert.equal(plan.exit, 0);
});
