// node --test bench/scripts/lib.test.mjs   (npm run bench:test)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CROP_ORDER, compositeTargets, REPO, bootstrapMean, mean, groupByPainter } from './lib.mjs';

test('groupByPainter splits tries by painter and sim version, oldest first, and keeps the release as a label', () => {
  const e = (painterVersion, simVersion, release, t) => ({ run: { painterVersion, simVersion, judgeVersion: 'J1', release, try: t } });
  const groups = groupByPainter([e('V097', '100', '0.2.0', 1), e('V096', '100', '0.1.0', 1), e('V096', '101', '0.3.0', 1),
    e('V097', '100', '0.2.1', 2), e('V096', '100', '0.1.0', 2)]);
  assert.deepEqual(groups.map(g => [g.painterVersion, g.simVersion, g.releases, g.entries.map(x => x.run.try)]), [
    ['V096', '100', ['0.1.0'], [1, 2]], ['V096', '101', ['0.3.0'], [1]], ['V097', '100', ['0.2.0', '0.2.1'], [1, 2]]]);
});

test('the bootstrap is seeded and brackets the mean', () => {
  const xs = [4.1, 4.9, 5.2, 5.6, 3.8, 4.4];
  const a = bootstrapMean(xs), b = bootstrapMean(xs);
  assert.deepEqual(a, b);
  assert.ok(a[0] <= mean(xs) && mean(xs) <= a[1]);
  assert.equal(bootstrapMean([5]), null);
});

test('repo skill discovery uses one directory through a relative Claude symlink', () => {
  const skills = path.join(REPO, '.agents', 'skills');
  const claude = path.join(REPO, '.claude', 'skills');
  assert.equal(fs.readlinkSync(claude), '../.agents/skills');
  assert.equal(fs.realpathSync(claude), fs.realpathSync(skills));
  for (const name of ['painting-planner', 'watercolor-technique']) {
    assert.ok(fs.readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8').startsWith('---'));
  }
});

test('V3 composites average its three published targets; other rounds their own', () => {
  assert.deepEqual(compositeTargets({ round: 'V3', settings: { crops: CROP_ORDER } }), ['hills', 'south-france', 'sargent']);
  assert.deepEqual(compositeTargets({ round: 'V1', settings: { crops: CROP_ORDER } }), CROP_ORDER);
});
