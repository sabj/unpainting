import { zstdDecompressSync } from 'node:zlib';

// The diagnostic writer appends a frame per flush. Node 25 stops at the
// first frame, while Node 26 can consume the whole fixture in one call.
export function decodeDelivery(bytes) {
  const frames = [];
  do {
    const { buffer, engine } = zstdDecompressSync(bytes, { info: true });
    const n = engine.bytesWritten;
    if (!(n > 0 && n <= bytes.length)) throw Error('Invalid delivery frame length');
    frames.push(buffer);
    bytes = bytes.subarray(n);
  } while (bytes.length);
  return Buffer.concat(frames);
}
