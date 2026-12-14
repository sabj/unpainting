// Which machine painted: this Mac (Metal) or a cloud render VM (Vulkan, UNPAINT_VM_ID). The two backends do not paint
// identically (0.6: the NVIDIA ink bug), so a benchmark is painted on one, and every look and final of a run says
// which. UNPAINT_RENDER_BACKEND declares the one a benchmark is painted on ("local", "vm" for any VM, or "vm:<id>");
// a run whose backend differs is refused before anything runs, and a look or final painted elsewhere is recorded as
// a difference (run-status.mjs counts it a machine failure).
import fs from 'node:fs';
import path from 'node:path';

/** The backend this process paints on: {kind: 'local' | 'vm', vmId}. */
export function backendHere(env = process.env) {
  return env.UNPAINT_VM_ID ? { kind: 'vm', vmId: env.UNPAINT_VM_ID } : { kind: 'local', vmId: null };
}

/** UNPAINT_RENDER_BACKEND read: null (not declared) or {kind, vmId (null: any VM)}; anything else throws. */
export function declaredBackend(env = process.env) {
  const v = (env.UNPAINT_RENDER_BACKEND ?? '').trim();
  if (!v) return null;
  if (v === 'local') return { kind: 'local', vmId: null };
  const m = /^vm(?::(.+))?$/.exec(v);
  if (m) return { kind: 'vm', vmId: m[1] ?? null };
  throw new Error(`UNPAINT_RENDER_BACKEND=${v}: say "local", "vm" or "vm:<id>"`);
}

/** Whether `b` (a backend painted on) is the declared one `d`. */
export const sameBackend = (d, b) => Boolean(d && b) && d.kind === b.kind && (d.kind !== 'vm' || d.vmId == null || d.vmId === b.vmId);

/** A run is started only on the declared backend: the reason it is refused, or null. */
export function refusedBackend(env = process.env) {
  const d = declaredBackend(env), here = backendHere(env);
  if (!d || sameBackend(d, here)) return null;
  return `this benchmark is painted on ${say(d)} (UNPAINT_RENDER_BACKEND=${env.UNPAINT_RENDER_BACKEND}), and this run would paint on ${say(here)}${here.kind === 'local' ? ' (UNPAINT_VM_ID is not set)' : ''}: it is not started`;
}
const say = b => (b.kind === 'local' ? 'this Mac' : `the cloud VM ${b.vmId ?? '(any)'}`);

/** The GPU a painting's backend.json names: {vendor, architecture, device, api} or null (a look stopped at a stage writes none). */
export function gpuOf(plate) {
  try {
    const bj = JSON.parse(fs.readFileSync(path.join(plate, 'backend.json'), 'utf8')), a = bj.adapterEvidence?.adapterInfo ?? {};
    const text = `${a.architecture ?? ''} ${a.description ?? ''} ${a.backendType ?? ''}`.toLowerCase();
    return { vendor: a.vendor ?? null, architecture: a.architecture ?? null, device: a.device ?? null, api: /metal/.test(text) ? 'metal' : /vulkan/.test(text) ? 'vulkan' : null, adapter: bj.adapter ?? null };
  } catch { return null; }
}

/** One painting's backend from its render record (render.mjs) and its plate folder. */
export function paintedOn(render, plate = null) {
  if (!render) return null;
  const kind = render.workerKind === 'vm' || render.mode === 'vm' ? 'vm' : 'local';
  return { kind, vmId: kind === 'vm' ? render.worker ?? null : null, gpu: plate ? gpuOf(plate) : null };
}

/**
 * A run's record of where it was painted: {declared, final, looks: [{look, kind, vmId, gpu}], kinds, uniform,
 * differs: [what was painted elsewhere than declared]}.
 */
export function runBackend({ env = process.env, looks = [], final = null }) {
  const d = declaredBackend(env);
  const lk = looks.map(l => ({ look: l.look ?? null, ...(paintedOn(l.painted?.render, l.painted?.plate) ?? { kind: null, vmId: null, gpu: null }) }));
  const all = [...lk.map(l => ({ what: `look ${l.look}`, ...l })), ...(final ? [{ what: 'the final', ...final }] : [])].filter(x => x.kind);
  const key = x => `${x.kind}:${x.vmId ?? ''}`, kinds = [...new Set(all.map(key))];
  const differs = d ? all.filter(x => !sameBackend(d, x)).map(x => `${x.what} on ${say(x)}`) : [];
  return { declared: d, final, looks: lk, kinds, uniform: kinds.length <= 1, differs };
}
