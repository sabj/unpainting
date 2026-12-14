// Owns isolated undo snapshots only. Transfer their buffers so serialization and
// native gzip never monopolize the simulation worker's input event loop.
export function createHistoryEncoder(start = () => new Worker(new URL('./history-encode-worker.js', import.meta.url), { type: 'module' })) {
  const worker = start(), pending = new Map(); let next = 0;
  const finish = (job, error, bytes) => {
    pending.delete(job.id); job.done = true;
    if (error) job.reject(error); else job.resolve(bytes);
  };
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id); if (!job) return;
    finish(job, data.error ? new Error(data.error) : null, data.bytes);
  };
  const fail = error => { for (const job of pending.values()) finish(job, error); };
  worker.onerror = event => fail(new Error(event.message || 'Undo encoder failed'));
  worker.onmessageerror = () => fail(new Error('Undo encoder message could not be decoded'));
  return { encode(value) {
    const buffers = new Set(), seen = new Set();
    const visit = v => {
      if (!v || typeof v !== 'object' || seen.has(v)) return;
      seen.add(v);
      if (ArrayBuffer.isView(v)) { if (v.buffer instanceof ArrayBuffer) buffers.add(v.buffer); return; }
      if (v instanceof ArrayBuffer) { buffers.add(v); return; }
      for (const x of Object.values(v)) visit(x);
    };
    visit(value);
    const job = { id: ++next, done: false };
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    // A pending idle attempt may be interrupted before the worker answers.
    // Keep its error observable when undo/autosave next awaits this same job.
    job.promise.catch(() => {});
    pending.set(job.id, job);
    try { worker.postMessage({ id: job.id, value }, [...buffers]); }
    catch (error) { finish(job, error); }
    return job;
  } };
}
