#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../src/planner/config/doctor.mjs";
import { getAuxGpuDevice, destroyAuxGpuDevice } from "../src/physics/gpu/aux-device.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const strictModels = process.argv.includes("--strict");
const report = runDoctor({ root, strictModels });
const gpu = await getAuxGpuDevice("auto");
report.checks.webgpu = { ok: Boolean(gpu), adapter: gpu?.adapter.info?.description || gpu?.adapter.info?.vendor || null };
destroyAuxGpuDevice();
if (!gpu) (report.warnings ??= []).push("no WebGPU adapter: paint with --gpu off (CPU, slow), or see docs/running.md");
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
