import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createFilmShooter } from './pen.mjs';
import { createOpticalFramer } from '../../physics/gpu/optical-framer.mjs';
import { createNativeOperationRecorder } from './native-operation-recorder.mjs';
import { recordingPolicy } from './recording.mjs';
import { framePolicy } from '../speed/frame-policy.mjs';
import { encodeFrame, frameFormat } from '../../physics/frame-file.mjs';
import { applyNativeOperation } from '../../../demos/lab/targets/film.js';

test('film capture drains in-flight optical frames when dried layers change so washes, line batches and stroke counters stay ordered', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pen-film-order-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const W = 8, H = 6, N = W * H;
  const pixels = Buffer.alloc(N * 3, 245);
  const base = Object.assign(new Float64Array(N * 3).fill(1), { _immutable: true });
  let port = null;
  const link = {
    stats: {},
    n: N,
    frameBytes: () => N * 3,
    post(message) {
      if (message.op === 'opticalPort') port = message.port;
      else if (message.op === 'opticalSnap') {
        const snap = Uint8Array.from(pixels);
        setTimeout(() => port.postMessage({ id: message.id, rgb: snap }, [snap.buffer]), 15);
      }
    },
  };
  const sheet = { _gpu: link, _layerVer: 0 };
  const recDir = path.join(out, 'native-operations');
  const recorder = createNativeOperationRecorder({ directory: recDir, width: W, height: H, diskFloor: 0 });
  const PENDING_IO = [];
  const FORMAT = frameFormat(true, Boolean(sharp.format.webp?.output?.file));
  let handed = false, drainCalls = 0;
  const ctx = {
    frame: 0,
    STAGE: { stage: 'paper', pass: 0, value: 0 },
    LAST_FRAME_STAGE: null,
    RESUMING: false,
    FRAME_POLICY: framePolicy({ video: true }),
    NATIVE_PAINT_MODE: { mode: 'fast' },
    RECORDING: recordingPolicy('medium'),
    NATIVE_MARK_COUNTS: { brush: 0, ink: 0, graphite: 0 },
    FRAMER: null,
    picture: () => Buffer.from(pixels),
    NATIVE_FILM_CAPTURE(rgb, event) {
      recorder.capture(rgb ?? ctx.picture(), event ?? { operation: 'film', stage: { ...ctx.STAGE }, marks: { ...ctx.NATIVE_MARK_COUNTS } });
    },
    framer() {
      if (ctx.FRAMER === false || !sheet._gpu) return null;
      if (!ctx.FRAMER && ctx.STAGE?.stage !== 'paint') return null;
      if (!ctx.FRAMER) {
        if (handed) return null;
        ctx.FRAMER = createOpticalFramer({
          sheet, prepare: () => base, out, outW: W, outH: H, n: N, w: W, h: H, W2: W, SC: 1,
          paperRGB: [245, 245, 245], onFrame: (rgb, event) => ctx.NATIVE_FILM_CAPTURE(rgb, event),
        });
        handed = true;
      }
      return ctx.FRAMER.active ? ctx.FRAMER : null;
    },
    async drainFrames() {
      drainCalls++;
      if (PENDING_IO.length) await Promise.all(PENDING_IO.splice(0));
      if (ctx.FRAMER) await ctx.FRAMER.drain();
    },
  };
  const writeFrame = async (rgb, name) => {
    if (PENDING_IO.length >= 6) await Promise.all(PENDING_IO.splice(0));
    PENDING_IO.push(encodeFrame(sharp(Buffer.from(rgb), { raw: { width: W, height: H, channels: 3 } }), name).toFile(path.join(out, name)));
  };
  const FRAMES = [], MARKTAPE = [];
  const { shoot } = createFilmShooter(ctx, { frameFormat: FORMAT, writeFrame, markTape: MARKTAPE, frames: FRAMES });

  try {
    recorder.capture(ctx.picture(), { operation: 'initial', stage: { ...ctx.STAGE }, marks: { ...ctx.NATIVE_MARK_COUNTS } });
    await shoot();

    // Opening line batch (synchronous before paint starts).
    pixels[0] = 20; ctx.NATIVE_MARK_COUNTS.ink = 4;
    ctx.STAGE = { stage: 'drawing', step: 'pen', batch: 1, of: 1, strokes: 4, laying: true };
    await shoot();

    // Three wash frames queued through createOpticalFramer during paint.
    for (let pass = 1; pass <= 3; pass++) {
      pixels[pass * 3] = 40 + pass * 20;
      ctx.NATIVE_MARK_COUNTS.brush += 10;
      ctx.STAGE = { stage: 'paint', pass, of: 3, value: pass };
      await shoot();
    }

    // Dried-layer edit (liftResist / liftStroke / fadePrep) increments _layerVer, deactivating the optical framer.
    sheet._layerVer++;
    pixels[12] = 250;

    // Closing ink line progression batches and finished frame run before finish.mjs's drainFrames().
    for (let batch = 1; batch <= 2; batch++) {
      pixels[15 + batch * 3] = 10 + batch;
      ctx.NATIVE_MARK_COUNTS.ink += 3;
      ctx.STAGE = { stage: 'ink', step: 'pen', batch, of: 2, strokes: batch * 3, laying: true };
      await shoot();
    }
    ctx.STAGE = { stage: 'finished' };
    await shoot();
    const handoffDrains = drainCalls;

    await ctx.drainFrames();
    recorder.finish(ctx.picture(), { stage: ctx.STAGE, marks: { ...ctx.NATIVE_MARK_COUNTS } });

    const manifest = JSON.parse(fs.readFileSync(path.join(recDir, 'operations.json'), 'utf8'));
    const filmEvents = manifest.events.filter(e => e.operation === 'film');
    assert.deepEqual(
      filmEvents.map(e => e.stage.stage === 'paint' ? `paint:${e.stage.pass}` : e.stage.batch ? `${e.stage.stage}:${e.stage.batch}` : e.stage.stage),
      ['paper', 'drawing:1', 'paint:1', 'paint:2', 'paint:3', 'ink:1', 'ink:2', 'finished'],
    );
    assert.deepEqual(filmEvents.map(e => e.marks.brush), [0, 0, 10, 20, 30, 30, 30, 30]);
    assert.deepEqual(filmEvents.map(e => e.marks.ink), [0, 4, 4, 4, 4, 7, 10, 10]);

    // Decode every exported native frame in playback order and check that deposited washes and closing lines never disappear.
    const rgb = new Uint8Array(N * 3);
    const decoded = [];
    for (const event of manifest.events) {
      const patch = event.file ? await sharp(path.join(recDir, event.file)).raw().toBuffer() : null;
      applyNativeOperation(rgb, W, H, event, patch);
      if (event.operation === 'film') decoded.push(Buffer.from(rgb));
    }
    assert.equal(decoded[2][3], 60);
    assert.equal(decoded[3][6], 80);
    assert.equal(decoded[4][9], 100);
    assert.equal(decoded[4][18], 245, 'closing line 1 is not yet present on paint:3');
    assert.equal(decoded[5][18], 11, 'closing line 1 appears on ink:1');
    assert.equal(decoded[5][21], 245, 'closing line 2 is not yet present on ink:1');
    assert.equal(decoded[6][18], 11, 'closing line 1 stays present on ink:2');
    assert.equal(decoded[6][21], 12, 'closing line 2 appears on ink:2');
    assert.equal(handoffDrains, 1, 'drains once at the framer-to-sync handoff without flushing every later frame');
  } finally {
    await ctx.FRAMER?.close();
    port?.close();
  }
});
