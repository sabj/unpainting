// Keep the exact JSON schema and order. A tape may exceed the maximum string length.
import fs from 'node:fs';
import path from 'node:path';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { markTapeJSON } from './mark-tape-json.mjs';

function* chunks(tape) {
  let parts = [], length = 0;
  for (const chunk of markTapeJSON(tape)) {
    parts.push(chunk);
    length += chunk.length;
    if (length >= 1024 * 1024) {
      yield parts.join('');
      parts = [];
      length = 0;
    }
  }
  if (length) yield parts.join('');
}

export async function writeMarkTape(dir, tape) {
  const plain = path.join(dir, 'marks.json');
  const compressed = plain + '.gz';
  // Continue an older output in its existing format. A stale twin would shadow a new tape.
  const file = fs.existsSync(plain) ? plain : compressed;
  if (file === plain && fs.existsSync(compressed)) throw Error('Two mark tapes in ' + dir);
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    const stream = fs.createWriteStream(tmp, { flags: 'wx' });
    if (file === plain) await pipeline(chunks(tape), stream);
    else await pipeline(chunks(tape), createGzip({level: 2}), stream);
    fs.renameSync(tmp, file);
    return file;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
