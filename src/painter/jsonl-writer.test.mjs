import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decodeDelivery } from '../../scripts/read-delivery-fixture.mjs';
import { createJSONLWriter, createPaintLog } from './runtime.mjs';
import { readJSONLines } from './stroke-composition.mjs';
import { onCheckFailure, check, setStrict, resetChecks } from '../physics/checks.mjs';

test('paint logs resume one format, keep plain runs, and stream every command on replay', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'value-commands.jsonl');
  const diag = path.join(dir, 'passage-delivery.jsonl');
  for (const id of [1, 2]) {
    const log = createPaintLog({ maxBytes: 1 });
    log.append(file, JSON.stringify({ id }) + '\n');
    log.append(diag, JSON.stringify({ id }) + '\n');
    log.close();
  }
  assert.deepEqual(await readJSONLines(file + '.gz'), [{ id: 1 }, { id: 2 }]);
  assert.equal(decodeDelivery(fs.readFileSync(diag + '.zst')).toString(), '{"id":1}\n{"id":2}\n');
  assert.ok(!fs.existsSync(file) && !fs.existsSync(diag));
  fs.writeFileSync(file, '{"id":3}\n');
  assert.throws(() => createPaintLog().append(file, '{}\n'), /Two copies/);
  fs.unlinkSync(file + '.gz');
  const legacy = createPaintLog();
  legacy.append(file, '{"id":4}\n');
  legacy.close();
  assert.deepEqual(await readJSONLines(file), [{ id: 3 }, { id: 4 }]);
});

test('delivery diagnostics survive flush, resume and a byte-for-byte decode', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'passage-delivery.jsonl.zst'), tape=path.join(dir,'value-commands.jsonl');
  const first=JSON.stringify({id:'étude', cells:Array(4096).fill(10)})+'\n', last='{"v":0.000000123}\n';
  const a=createJSONLWriter({maxBytes:40});
  a.append(file,first);
  assert.deepEqual(decodeDelivery(fs.readFileSync(file)),Buffer.from(first));
  a.append(tape,last);
  a.close();
  const b=createJSONLWriter();
  b.append(file,last);b.close();
  const packed=fs.readFileSync(file);
  assert.ok(packed.length < first.length);
  assert.deepEqual(decodeDelivery(packed),Buffer.from(first+last));
  assert.equal(fs.readFileSync(tape,'utf8'),last);
  packed[packed.length-1]^=1;
  assert.throws(()=>decodeDelivery(packed));
});

test('buffered JSONL snapshots, bounds, append order and failure flush', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jsonl-')), file=path.join(dir,'a.jsonl');
  const writer=createJSONLWriter({maxBytes:32}), remove=onCheckFailure(writer.flush);
  try {
    const record={a:[1]}; writer.append(file,JSON.stringify(record)+'\n'); record.a.push(2);
    assert.equal(fs.existsSync(file),false);
    setStrict(true); assert.throws(()=>check('test',false),/test/);
    assert.equal(fs.readFileSync(file,'utf8'),'{"a":[1]}\n');
    writer.append(file,JSON.stringify({text:'é'.repeat(40)})+'\n');
    assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,2);
    writer.append(file,'{"last":true}\n'); writer.close(); writer.close();
    assert.equal(JSON.parse(fs.readFileSync(file,'utf8').trim().split('\n').at(-1)).last,true);
  } finally {remove();resetChecks();writer.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('exit and uncaught throw hooks preserve pending lines', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jsonl-exit-'));
  try { for(const action of ['process.exit(0)','throw Error("expected")']) {
    const file=path.join(dir,action.startsWith('throw')?'throw.jsonl':'exit.jsonl');
    const run=spawnSync(process.execPath,['--input-type=module','-e',`
      import {createJSONLWriter} from ${JSON.stringify(new URL('./runtime.mjs',import.meta.url).href)};
      const w=createJSONLWriter();process.on('exit',w.close);process.on('uncaughtExceptionMonitor',w.flush);
      w.append(${JSON.stringify(file)},'{"evidence":true}\\n');${action};
    `]);
    assert.equal(run.status,action.startsWith('throw')?1:0);
    assert.equal(fs.readFileSync(file,'utf8'),'{"evidence":true}\n');
  }} finally {fs.rmSync(dir,{recursive:true,force:true});}
});
