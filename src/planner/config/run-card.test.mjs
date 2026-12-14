import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeRunCard } from "./run-card.mjs";
import { check, resetChecks } from "../../physics/checks.mjs";

test('final run cards retain the intake source hash without reopening the original',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sealed-run-card-'));
 try {
  const image=path.join(tmp,'original.png');fs.writeFileSync(image,'original');
  const read=fs.readFileSync;
  fs.readFileSync=(file,...rest)=>{if(file===image)throw Error('original is sealed');return read(file,...rest);};
  try {assert.equal(writeRunCard({root:tmp,imageFile:image,provenance:{targetSHA256:'intake-hash'}}).targetSHA256,'intake-hash');}
  finally{fs.readFileSync=read;}
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test("writeRunCard records input hashes, segments, drawing stages, GPU backend and clean tree state", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-card-test-"));
  try {
    const img = path.join(tmp, "target.png");
    const plan = path.join(tmp, "plan.json");
    const paint = path.join(tmp, "painting.png");
    fs.writeFileSync(img, "target-bytes");
    fs.writeFileSync(plan, "{\"subject\":\"mittens\"}");
    fs.writeFileSync(paint, "painting-bytes");

    resetChecks();
    const log = console.log; console.log = () => {};
    try { check("bare-paper contact", false, { cells: 2 }); } finally { console.log = log; }
    const card = writeRunCard({
      root: tmp,
      out: tmp,
      args: ["--image", "target.png", "--valueplan", "plan.json"],
      subject: "mittens",
      imageFile: "target.png",
      planFile: "plan.json",
      drawingOrder: "first",
      drawingMedium: "ink",
      code: { commit: "abc12345", git: true, dirty: false, tracked: [], untracked: [] },
      segments: { backend: "sam", model: { backend: "sam", model: "vit_b" }, regions: 42, foreground: 18, cached: true },
      gpu: { backend: "gpu", fallback: false, adapter: "apple-m4", device: "Metal" },
      palette: { keys: ["hansa", "cerulean"], guard: { action: "replaced", forced: ["sepia"], own: ["hansa", "cerulean"] } },
      phases: ["load 0.2s", "paint 12.1s"],
      seconds: 12.3,
      exitCode: 0,
    });

    assert.equal(card.subject, "mittens");
    assert.equal(card.cleanTree, true);
    assert.equal(card.dirtyTrackedFiles, 0);
    assert.equal(card.segments.backend, "sam");
    assert.equal(card.segments.regions, 42);
    assert.equal(card.gpuBackend.fallback, false);
    assert.equal(typeof card.targetSHA256, "string");
    assert.equal(typeof card.planSHA256, "string");
    assert.equal(typeof card.paintingSHA256, "string");
    assert.equal(card.palette.guard.action, "replaced");
    assert.equal(fs.existsSync(path.join(tmp, "run-card.json")), true);
    assert.equal(card.continuedChecks.total, 1);
    assert.equal(card.continuedChecks.checks["bare-paper contact"].count, 1);
  } finally {
    resetChecks();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeRunCard records the medium decision with its evidence under the drawing", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-card-medium-"));
  try {
    const decision = { medium: "pencil", basis: "source", vetoed: true, evidence: { penSharePct: 0.31, penFirstPct: 0.5, inkRequestedBy: ["--inkrecipe wash"], planDeclared: null, planStyles: [] }, note: "medium pencil: ink is removed" };
    const card = writeRunCard({ root: tmp, out: tmp, mediumDecision: decision, code: { commit: "abc12345", git: true, dirty: false, tracked: [], untracked: [] } });
    assert.deepEqual(card.drawing.mediumDecision, decision);
    assert.equal(writeRunCard({ root: tmp, out: tmp, code: null }).drawing.mediumDecision, undefined);
  } finally {
    resetChecks();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("writeRunCard records the source size, the sheet against it and the enlargement the run accepted", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-card-scale-"));
  try {
    const dims = { sourceWidth: 300, sourceHeight: 263, paintWidth: 300, paintHeight: 263, enlargement: 1, sheetWidth: 300, sourceScale: 1, sourceScaleAllowed: 1 };
    assert.deepEqual(writeRunCard({ root: tmp, out: tmp, dimensions: dims }).dimensions, dims);
    // a card from before the setting keeps its sizes and says nothing about the scale
    assert.deepEqual(writeRunCard({ root: tmp, out: tmp, dimensions: { sourceWidth: 300, paintWidth: 1200, enlargement: 4 } }).dimensions,
      { sourceWidth: 300, sourceHeight: null, paintWidth: 1200, paintHeight: null, enlargement: 4, sheetWidth: null, sourceScale: null, sourceScaleAllowed: null });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("the run card carries the caption block that labels its image: subject, code, mode, sizes, sheet and date", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-card-caption-"));
  try {
    const caption = { subject: "overlook-art", role: null, codeSHA: "25a5feaa", looking: "looking", speed: "fast", sourcePx: "1086x1448", renderWidth: 1086, sheetMm: 280, date: "2026-11-18T17:40:00.000Z" };
    const card = writeRunCard({ root: tmp, out: tmp, args: [], caption });
    assert.deepEqual(card.caption, caption);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "run-card.json"), "utf8")).caption, caption);
    assert.equal(writeRunCard({ root: tmp, out: tmp, args: [] }).caption, null, "no caption, none written");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});


test("writeRunCard records drawing.contrastCapped when drawing contrast is background-limited", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-card-capped-"));
  try {
    const cap = { requested: 29.7, attained: 27.93, shortfall: 1.77, maxShortfall: 2, reason: "background-limited booked wash ceiling" };
    const card = writeRunCard({ root: tmp, out: tmp, drawingContrastCapped: cap });
    assert.deepEqual(card.drawing.contrastCapped, cap);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, "run-card.json"), "utf8")).drawing.contrastCapped, cap);
    assert.equal(writeRunCard({ root: tmp, out: tmp }).drawing.contrastCapped, undefined);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
