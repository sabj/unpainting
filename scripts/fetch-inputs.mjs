// The benchmark's prepared inputs (subject list, studies, drawings, named forms) for the 15 pictures, from the
// v0.6.0 release: downloads the bundle, checks its sha256, unpacks it into data/ and checks every file against
// bench/inputs-manifest.json.   npm run fetch-inputs   (UNPAINT_INPUTS_URL picks another copy)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL_ = process.env.UNPAINT_INPUTS_URL || 'https://github.com/sabj/unpainting/releases/download/v0.6.0/unpainting-0.6-inputs.tar.zst';
const SHA = 'f19f70391eb4c76744135a4936356491049d2b24170ff6c87f58f8bb1b31843d';
const DATA = path.join(ROOT, 'data');
const tmp = path.join(ROOT, 'work', 'unpainting-0.6-inputs.tar.zst');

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

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'inputs-manifest.json'), 'utf8'));
let n = 0;
for (const p of manifest.pictures) for (const f of p.files) {
  if (f.absent) continue;
  const file = path.join(DATA, f.path);
  if (!fs.existsSync(file) || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== f.sha256) throw new Error(`${f.path} is missing or differs from the manifest`);
  n++;
}
console.log(`${n} input files in ${DATA}, all match bench/inputs-manifest.json`);
