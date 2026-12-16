import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runDoctor } from "./doctor.mjs";

test("runDoctor passes when git, line python, seg python, SAM checkpoint and disk floor are healthy", () => {
  const report = runDoctor({
    root: "/repo",
    env: { PAINTER_LINES_PYTHON: "/venv/lines/bin/python" },
    segPythonPath: "/venv/seg/bin/python",
    samCheckpointPath: "/models/sam_vit_b_01ec64.pth",
    exists: () => true,
    state: { commit: "deadbeef1234", git: true, dirty: false, tracked: [], untracked: [], diffSha256: null },
    statfs: () => ({ bavail: 25 * 1024, bsize: 1024 ** 2 }),
    run: () => ({ status: 0, stdout: JSON.stringify({ python: "3.12.0", numpy: "2.0.2", opencv: "4.11.0", "scikit-image": "0.24.0", torch: "2.6.0", segment_anything: "1.0" }) }),
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);
});

test("runDoctor fails loudly on dirty git, fallback python or low disk", () => {
  const report = runDoctor({
    root: "/repo",
    env: {},
    exists: () => false,
    state: { commit: "deadbeef1234", git: true, dirty: true, tracked: ["src/painter/paint-plate.mjs"], untracked: [], diffSha256: "abc" },
    statfs: () => ({ bavail: 10 * 1024, bsize: 1024 ** 2 }),
    run: () => ({ status: 3, stdout: "{}" }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.failures.length >= 4, true);
});

test("doctor passes on an environment with no lineart packages or weights", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-no-lineart-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = {
    root, env: { PAINTER_LINES_PYTHON: "/venv/lines/bin/python" },
    segPythonPath: "/venv/seg/bin/python", samCheckpointPath: "/models/sam_vit_b_01ec64.pth",
    exists: () => true,
    state: { commit: "deadbeef1234", git: true, dirty: false, tracked: [], untracked: [] },
    statfs: () => ({ bavail: 25 * 1024, bsize: 1024 ** 2 }),
    // no torch beside the line tools, no controlnet_aux, no work/line-models
    run: () => ({ status: 0, stdout: JSON.stringify({ python: "3.12.0", numpy: "2.0.2", opencv: "4.11.0", "scikit-image": "0.24.0", torch: "2.6.0", segment_anything: "1.0" }) }),
  };
  const report = runDoctor(options);
  assert.equal(report.ok, true);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(Object.keys(report.checks), ["code", "linePython", "segPython", "samCheckpoint", "disk"]);
  assert.deepEqual(runDoctor({ ...options, samCheckpointPath: null }).failures, ["SAM checkpoint sam_vit_b_01ec64.pth missing"]);
  assert.match(runDoctor({ ...options, state: { ...options.state, dirty: true, tracked: ["a"] } }).failures.join(), /working tree is dirty/);
  assert.match(runDoctor({ ...options, statfs: () => ({ bavail: 1024, bsize: 1024 ** 2 }) }).failures.join(), /below 20 GiB floor/);
});

test("npm run doctor -- --strict checks no lineart packages or weights", () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../../scripts/doctor.mjs", import.meta.url)), "--strict"],
    { encoding: "utf8", timeout: 120000 });
  const report = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(report.checks), ["code", "linePython", "segPython", "samCheckpoint", "disk", "webgpu"]);
  if (!report.checks.webgpu.ok) assert.match(report.failures.join(), /hardware WebGPU required/);
  assert.equal(r.status === 0, report.ok);
  assert.doesNotMatch(r.stdout + r.stderr, /lineart|controlnet|line-models|sk_model/i);
});
