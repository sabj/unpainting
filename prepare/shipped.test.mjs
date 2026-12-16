import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SHEET_RULE, standardSheet } from '../harness/sheet-rule.mjs';
import { loadRegistry } from '../harness/subjects.mjs';
import { buildManifest, verifyManifest, verifyShipped, PREPARATION_ROLES } from './manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// One shipped picture as the release bundle holds it: run inputs on disk, its preparation files (classification, drawing
// picture, line map) pinned in the record but not shipped.
function bundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unpaint-shipped-'));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  const sha = f => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
  for (const [f, t] of Object.entries({ 'src.png': 'S', 'v-lines.json': '1', 'v-vectors.json': '2', 'studies/a-study_1.png': 'A', 'studies/a-study_2.png': 'B', 'studies/a-study_3.png': 'C', 'labels/a.json': '{}', 'named-forms/a-qs/named-sam.png': 'm', 'named-forms/a-qs/labels.json': 'l' })) put(f, t);
  put('named-forms/a-qs/receipt.json', JSON.stringify({ schema: 'named-sam-v1', source: { sha256: sha('src.png') }, mask: { path: 'named-sam.png', sha256: sha('named-forms/a-qs/named-sam.png') }, labels: { path: 'labels.json', sha256: sha('named-forms/a-qs/labels.json') }, forms: [] }));
  const std = standardSheet([1000, 1000]);
  const rec = { id: 'a-qs', inputId: 'a', source: { path: 'src.png', px: [1000, 1000], sha256: sha('src.png') }, sheet: { rule: SHEET_RULE, widthMm: std.widthMm, heightMm: std.widthMm, cellsAcross: { full: std.cells } },
    class: { value: 'pencil', file: 'classify/a.json', sha256: 'c'.repeat(64) }, studySeed: { chosen: 7, final: true, seedsOnDisk: [7] },
    inputs: { drawing: { path: 'guides/a-layin.png', sha256: 'd'.repeat(64) }, linemap: { path: 'classify/a-linemap.png', sha256: 'e'.repeat(64) },
      drawingVectors: { stem: 'v', files: [{ path: 'v-lines.json', sha256: sha('v-lines.json') }, { path: 'v-vectors.json', sha256: sha('v-vectors.json') }] },
      studies: Object.fromEntries([1, 2, 3].map(i => [`study_${i}`, { path: `studies/a-study_${i}.png`, sha256: sha(`studies/a-study_${i}.png`), detail: i / 4 }])) },
    labels: { path: 'labels/a.json', sha256: sha('labels/a.json') } };
  const writeRegistry = subjects => fs.writeFileSync(path.join(dir, 'SUBJECTS.json'), JSON.stringify({ subjects }));
  writeRegistry([rec]);
  const doc = buildManifest([{ id: 'a-qs', title: 'A' }], [rec], dir, { now: '2026-12-16' });
  const check = (d = doc) => verifyShipped(d, dir, loadRegistry(path.join(dir, 'SUBJECTS.json')));
  return { dir, put, rec, doc, check, writeRegistry, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a shipped copy runs without its preparation files; the strict check still names them', () => {
  const b = bundle();
  try {
    assert.equal(b.doc.pictures[0].prepared, false);
    assert.deepEqual(b.doc.pictures[0].files.filter(f => f.absent).map(f => f.role).sort(), [...PREPARATION_ROLES].sort());
    assert.deepEqual(b.check(), []);
    assert.equal(verifyManifest(b.doc, b.dir).length, 3);
    assert.match(verifyManifest(b.doc, b.dir).join('\n'), /not prepared: line classification: classify\/a\.json is not on disk/);
  } finally { b.done(); }
});

test('a missing or altered run input is a fault', () => {
  const cases = [
    ['study changed', b => b.put('studies/a-study_2.png', 'X'), [/study_2 studies\/a-study_2\.png differs from the manifest/, /study 2 changed/]],
    ['vectors missing', b => fs.rmSync(path.join(b.dir, 'v-vectors.json')), [/missing drawing vectors v-vectors\.json/, /missing drawing file/]],
    ['labels changed', b => b.put('labels/a.json', '{"x":1}'), [/labels labels\/a\.json differs/, /labels changed/]],
    ['receipt missing', b => fs.rmSync(path.join(b.dir, 'named-forms/a-qs/receipt.json')), [/missing named forms named-forms\/a-qs\/receipt\.json/, /missing named-forms receipt/]],
    ['mask changed', b => b.put('named-forms/a-qs/named-sam.png', 'M'), [/named-sam\.png differs from the manifest/, /named-forms mask changed/]],
  ];
  for (const [what, spoil, want] of cases) {
    const b = bundle();
    try { spoil(b); const got = b.check().join('\n'); for (const re of want) assert.match(got, re, what); } finally { b.done(); }
  }
});

test('a wrong subject list is a fault, as is a run input the manifest declares absent', () => {
  let b = bundle();
  try {
    // a list pinning another study: the run refuses the file the manifest accepts
    const other = structuredClone(b.rec); other.inputs.studies.study_1.sha256 = 'f'.repeat(64); b.writeRegistry([other]);
    assert.match(b.check().join('\n'), /study 1 changed: .* the record pins ffffffffffff/);
    // a list pointing at a file the manifest does not list
    const moved = structuredClone(b.rec); b.put('labels/b.json', '{}'); moved.labels = { path: 'labels/b.json', sha256: crypto.createHash('sha256').update('{}').digest('hex') }; b.writeRegistry([moved]);
    assert.match(b.check().join('\n'), /a run reads labels labels\/b\.json, which the manifest does not list/);
    b.writeRegistry([]);
    assert.match(b.check().join('\n'), /a-qs: no subject "a-qs"/);
  } finally { b.done(); }
  b = bundle();
  try {
    const doc = structuredClone(b.doc), p = doc.pictures[0], f = p.files.find(x => x.role === 'study_3');
    f.absent = true; p.absent.push(`study_3: ${f.path} is not on disk`);
    const got = b.check(doc).join('\n');
    assert.match(got, /lists the run input study_3 studies\/a-study_3\.png as absent/);
    assert.match(got, /not ready to run: study_3/);
    const seed = structuredClone(b.doc); seed.pictures[0].absent.push('the study seed is not final (pending)');
    assert.match(b.check(seed).join('\n'), /not ready to run: the study seed is not final/);
  } finally { b.done(); }
});

test('the committed manifest declares only preparation files absent', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'inputs-manifest.json'), 'utf8'));
  for (const p of doc.pictures) for (const f of p.files) if (f.absent) assert.ok(PREPARATION_ROLES.includes(f.role), `${p.id} ${f.role}`);
});

test('verify-shipped exits 1 on a fault and 0 on a clean copy', () => {
  const b = bundle();
  try {
    const mf = path.join(b.dir, 'manifest.json'); fs.writeFileSync(mf, JSON.stringify(b.doc));
    const run = () => spawnSync(process.execPath, [path.join(ROOT, 'prepare/manifest.mjs'), 'verify-shipped', mf, '--root', b.dir], { encoding: 'utf8' });
    let r = run(); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /3 preparation files declared absent/);
    b.put('studies/a-study_1.png', 'X'); r = run(); assert.equal(r.status, 1); assert.match(r.stdout, /faults: this copy cannot run/);
  } finally { b.done(); }
});
