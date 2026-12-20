import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { trimRunCache, maintainRunCache } from './cache-budget.mjs';

const hash = 'a'.repeat(32);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-budget-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const dir = path.join(root, 'work', 'cache');
  function add(name, when = 10) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, Buffer.alloc(8192, 1));
    fs.utimesSync(file, when, when);
    return file;
  }
  return {root, dir, add};
}
test('evict the oldest whole planner entry across partitions, including its variants', t => {
  const {dir,add} = fixture(t);
  const id = 'paint-plain/value-plan-' + hash;
  const group = [add(id+'.json'),add(id+'-'+hash.slice(0,16)+'.bin'),add(id+'-'+'b'.repeat(16)+'.bin')];
  const paper = add('paint-0123456789/paper-'+hash+'.bin', 20);
  const {bytes} = trimRunCache(dir, {partitions: true, free: Infinity});
  assert.ok(bytes > 0);
  const result = trimRunCache(dir, {partitions: true, free: Infinity, budget: bytes-1});
  assert.equal(group.some(f=>fs.existsSync(f)), false);
  assert.ok(result.removed < bytes && fs.existsSync(paper));
});
test('low disk space evicts only known cache files, even with a matching symlink', t => {
  const {root,dir,add} = fixture(t);
  const disposable = add('paper-'+hash+'.bin');
  const keep = ['marks.json','value-commands.jsonl','painting.png','passage-delivery.jsonl.zst',
    'note-'+hash+'.json','paper-'+hash+'.bin.123.tmp','other/paper-'+hash+'.bin'].map(f=>add(f));
  fs.symlinkSync(keep[0],path.join(dir,'paper-'+hash+'.json'));
  fs.symlinkSync(path.join(dir,'other'),path.join(dir,'paint-plain'));
  maintainRunCache(root, {dir,enabled:false});
  assert.ok(fs.existsSync(disposable));
  trimRunCache(dir,{free:0,partitions:true});
  assert.ok(!fs.existsSync(disposable));
  assert.ok(keep.every(f=>fs.existsSync(f)));
  assert.ok(fs.lstatSync(path.join(dir,'paper-'+hash+'.json')).isSymbolicLink());
});
