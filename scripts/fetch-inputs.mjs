// The benchmark's prepared inputs (subject list, studies, drawings, named forms) for the 15 pictures, from the
// v0.6.2 release: downloads the bundle, checks its sha256, unpacks it into data/ and checks every file against
// bench/inputs-manifest.json.   npm run fetch-inputs   (UNPAINT_INPUTS_URL picks another copy)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { verifyShipped } from '../prepare/manifest.mjs';
import { loadRegistry } from '../harness/subjects.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL_ = process.env.UNPAINT_INPUTS_URL || 'https://github.com/sabj/unpainting/releases/download/v0.6.2/unpainting-0.6.2-inputs.tar.zst';
const SHA = '981cc3ece6b1b6c4a2b7fbae059ea72390c062d7f9545851c5703e19c8da0d05';
const DATA = path.join(ROOT, 'data');
const tmp = path.join(ROOT, 'work', 'unpainting-0.6.2-inputs.tar.zst');

fs.mkdirSync(path.dirname(tmp), { recursive: true });
if (!fs.existsSync(tmp) || crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex') !== SHA) {
  console.log(`downloading ${URL_}`);
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`${URL_}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  const got = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
  if (got !== SHA) throw new Error(`bundle sha256 ${got}, expected ${SHA}`);
}
fs.mkdirSync(DATA, { recursive: true });
const tar = spawn('tar', ['-xf', '-', '-C', DATA, '--strip-components', '1'], { stdio: ['pipe', 'inherit', 'inherit'] });
const done = new Promise((ok, no) => tar.on('close', c => (c === 0 ? ok() : no(new Error(`tar exited ${c}`)))));
await pipeline(fs.createReadStream(tmp), zlib.createZstdDecompress(), tar.stdin);
await done;

// what a run reads (prepare/manifest.mjs verify-shipped): every listed file, every picture as a run checks it
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'inputs-manifest.json'), 'utf8'));
const faults = verifyShipped(manifest, DATA, loadRegistry(path.join(DATA, 'SUBJECTS.json')));
if (faults.length) throw new Error(`the inputs in ${DATA} cannot run the benchmark:\n  ${faults.join('\n  ')}`);
const n = manifest.pictures.reduce((k, p) => k + p.files.filter(f => !f.absent).length, 0);
console.log(`${n} input files in ${DATA}, all match bench/inputs-manifest.json; all ${manifest.pictures.length} pictures pass the run's input check`);
