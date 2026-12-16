#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../src/planner/config/doctor.mjs";
import { openGpu } from "../src/physics/gpu/stepfull.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const report = runDoctor({ root });
try {
  const { create, globals } = await import("webgpu");
  Object.assign(globalThis, globals);
  const { device, name } = await openGpu(create(process.env.DAWN_FLAGS?.split(" ") ?? []), { hardware: true });
  report.checks.webgpu = { ok: true, adapter: name };
  device.destroy();
} catch (error) {
  report.checks.webgpu = { ok: false, adapter: null };
  report.failures.push(`hardware WebGPU required: ${error.message}`);
  report.ok = false;
}
console.log(JSON.stringify(report, null, 2));
for (const w of report.warnings ?? []) console.error(`doctor warning: ${w}`);
if (!report.ok) {
  console.error(`doctor failed: ${report.failures.join("; ")}`);
  const fixes = new Set();
  for (const f of report.failures) {
    if (/line python/.test(f)) fixes.add("bash prepare/setup-lines.sh");
    if (/seg python|SAM checkpoint/.test(f)) fixes.add("bash prepare/setup-seg.sh");
  }
  if (fixes.size) console.error(`to fix: ${[...fixes].join(" && ")} (docs/running.md)`);
  process.exit(1);
}
process.exit(0);
