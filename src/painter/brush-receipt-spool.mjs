// Deferred joining of GPU-appended compact brush receipts into value-commands.jsonl and wash-delivery.jsonl.
// Spools pending value-commands lines to a temporary gzip file during painting (O(1) RAM regardless of stroke count),
// resolves the GPU indexed receipt buffer in one host readback after painting, and streams the resolved records back
// into the real logs in exact chronological order without per-stroke host reads or estimated fallbacks.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { createJSONLWriter } from './runtime.mjs';

export function createBrushReceiptJournal({ out, JSONL, sheet }) {
  const commandsFile = path.join(out, 'value-commands.jsonl');
  const commandsResolved = path.resolve(commandsFile);
  const washDeliveryFile = path.join(out, 'wash-delivery.jsonl');
  const origAppend = JSONL.append.bind(JSONL);
  const origClose = JSONL.close.bind(JSONL);

  let spoolWriter = null;
  let spoolPath = null;
  let spoolSeq = 0;
  let pendingCommands = 0;
  const pendingWash = [];

  const closeSpool = ({ unlink = false } = {}) => {
    const writer = spoolWriter, file = spoolPath;
    spoolWriter = null;
    spoolPath = null;
    if (writer) writer.close();
    if (unlink && file) {
      try { fs.rmSync(file, { force: true }); } catch {}
    }
    return file;
  };

  JSONL.append = (file, line) => {
    if (spoolWriter && path.resolve(file) === commandsResolved) {
      spoolWriter.append(spoolPath, line);
      return;
    }
    origAppend(file, line);
  };
  JSONL.close = () => {
    closeSpool({ unlink: true });
    origClose();
  };

  const ensureSpool = () => {
    if (!spoolWriter) {
      spoolPath = path.join(out, `.value-commands-brush-pending-${process.pid}-${++spoolSeq}.jsonl.gz`);
      spoolWriter = createJSONLWriter();
    }
  };

  return {
    recordStroke({ record, beforeIndex = null, afterIndex, paperRefs, brushAfter }) {
      const paperOnly = afterIndex === null && paperRefs?.length && brushAfter;
      if (!paperOnly && (!Number.isInteger(afterIndex) || afterIndex < 0)) {
        throw new RangeError(`Deferred brush receipt requires non-negative integer afterIndex, got ${afterIndex}`);
      }
      ensureSpool();
      spoolWriter.append(spoolPath, `\t${JSON.stringify({ record, beforeIndex, afterIndex, paperRefs, brushAfter })}\n`);
      pendingCommands++;
    },
    deferWashReceipt(receipt, deltas = []) {
      pendingWash.push({ receipt, deltas });
    },
    hasPendingWashReceipts() {
      return pendingWash.length > 0;
    },
    hasPending() {
      return pendingCommands > 0 || pendingWash.length > 0 || (sheet?._gpu?.receiptMeta?.length ?? 0) > 0 ||
        (sheet?._gpu?.paperReceiptCount ?? 0) > 0;
    },
    async resolve() {
      const gpuPending = sheet?._gpu?.receiptMeta?.length ?? 0;
      const paperPending = sheet?._gpu?.paperReceiptCount ?? 0;
      if (!spoolWriter && !pendingWash.length && !gpuPending && !paperPending) {
        return { resolved: 0, commands: 0, washes: 0 };
      }
      const resolved = gpuPending ? sheet._gpu.readBrushReceipts({ reset: true }) : [];
      const decodePaper = paperPending ? sheet._gpu.readPaperReceipts() : null;
      let joinedCommands = 0, joinedPaper = 0;
      const file = closeSpool({ unlink: false });
      if (file) {
        try {
          const input = fs.createReadStream(file).pipe(zlib.createGunzip());
          const lines = readline.createInterface({ input, crlfDelay: Infinity });
          for await (const line of lines) {
            if (!line) continue;
            if (!line.startsWith('\t')) {
              origAppend(commandsFile, `${line}\n`);
              continue;
            }
            const { record, beforeIndex, afterIndex, paperRefs, brushAfter: immediate } = JSON.parse(line.slice(1));
            for (const ref of paperRefs ?? []) {
              const field = ['primary', 'neighbors'][ref.slot];
              if (!decodePaper || !field || record[field] !== null || ref.index !== joinedPaper) {
                throw Error(`Missing or out-of-order GPU paper receipt for ${record.id} at ${joinedPaper}`);
              }
              record[field] = decodePaper(ref);
              joinedPaper++;
            }
            const brushBefore = beforeIndex != null ? resolved[beforeIndex] : record.brushBefore;
            const brushAfter = afterIndex === null ? immediate : resolved[afterIndex];
            if (!brushBefore || !brushAfter) {
              throw new Error(`Missing resolved GPU brush receipt (before=${beforeIndex}, after=${afterIndex}, resolved=${resolved.length})`);
            }
            origAppend(commandsFile, `${JSON.stringify({ ...record, brushBefore, status: 'EXECUTED', brushAfter })}\n`);
            joinedCommands++;
          }
        } finally {
          try { fs.rmSync(file, { force: true }); } catch {}
        }
      }
      if (joinedPaper !== paperPending) throw Error(`Joined ${joinedPaper} of ${paperPending} GPU paper receipts`);
      const washes = pendingWash.splice(0);
      for (const { receipt, deltas } of washes) {
        for (const { paint, brushToSheet, beforePigment, beforeIndex, afterIndex } of deltas) {
          const before = beforeIndex != null ? resolved[beforeIndex]?.pigmentMass : beforePigment;
          const after = resolved[afterIndex]?.pigmentMass;
          if (!before || !after) {
            throw new Error(`Missing resolved GPU brush receipt for wash delivery (before=${beforeIndex}, after=${afterIndex}, resolved=${resolved.length})`);
          }
          const acc = paint ? receipt.brushReleasedPigment : receipt.waterBrushPigmentChange;
          for (let j = 0; j < acc.length; j++) acc[j] += (before[j] - after[j]) * brushToSheet;
        }
        origAppend(washDeliveryFile, `${JSON.stringify(receipt)}\n`);
      }
      pendingCommands = 0;
      return { resolved: resolved.length, commands: joinedCommands, washes: washes.length };
    },
    close() {
      closeSpool({ unlink: true });
    },
  };
}
