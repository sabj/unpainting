#!/usr/bin/env node
// L4b-only CLI for inspecting and selectively importing optional Auto washes or brush groups
// into an independent painting-script 2 author script. Runs standalone inside an L4b session
// folder (with open-book/auto-source.json) or in-repo against final-plan.bin.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AUTO_SOURCE_FORMAT,
  assertOpenBookLevel,
  catalogAutoWashes,
  importAutoToScript,
} from './import-auto-core.mjs';

function parseCliArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  const positional = [];
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next == null || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, flags, positional };
}

async function loadSourceFile(autoPath, { listingPath = null, level = 'L4b' }) {
  assertOpenBookLevel(level);
  if (!autoPath) throw new Error('missing --auto <final-plan.bin | auto-source.json>');
  if (!fs.existsSync(autoPath)) throw new Error(`--auto file not found: ${autoPath}`);
  if (autoPath.endsWith('.json')) {
    const parsed = JSON.parse(fs.readFileSync(autoPath, 'utf8'));
    if (parsed?.format !== AUTO_SOURCE_FORMAT) {
      throw new Error(`--auto ${autoPath} is not "${AUTO_SOURCE_FORMAT}"`);
    }
    return parsed;
  }
  const { loadAutoSource } = await import('./auto-source.mjs');
  return loadAutoSource(autoPath, { listingPath, level });
}

function usage() {
  return [
    'L4b-only Auto wash & brush-group importer (independent painting-script 2 output):',
    '  node harness/open-book/import-auto.mjs inspect --auto <final-plan.bin|auto-source.json> [--level L4b] [--stage N] [--kind K] [--form TEXT] [--brush-group KEY] [--box x0,y0,x1,y1] [--wash N] [--limit N] [--json]',
    '  node harness/open-book/import-auto.mjs import --auto <final-plan.bin|auto-source.json> --spec <request.json> --out <script.json> [--base <script.json>] [--shapes <shapes.json>] [--listing <plan-to-edit.json>] [--report <report.json>] [--budget <budget.json>] [--verify] [--level L4b]',
    '  node harness/open-book/import-auto.mjs export-source --auto <final-plan.bin> --out <auto-source.json> [--listing <plan-to-edit.json>] [--level L4b]',
  ].join('\n');
}

function formatCatalogTable(rows) {
  const lines = [];
  for (const r of rows) {
    const groups = r.brushGroups.map(g => `${g.key}(${g.strokes})`).join(', ');
    const forms = r.forms.map(f => `${f.name}:${Math.round(f.share * 100)}%`).join(', ') || 'unnamed';
    lines.push(
      `#${r.wash}${r.refId ? `[${r.refId}]` : ''} s${r.stage} sess${r.session} ${r.kind} (${r.move}) ` +
      `strokes=${r.strokes} area=${r.areaMm2}mm2 swatch=${r.paint?.swatch ?? '?'} ` +
      `graded=${r.graded ? 'yes' : 'no'} groups=[${groups}] forms=[${forms}]`,
    );
  }
  return lines.join('\n');
}

async function main() {
  const { cmd, flags } = parseCliArgs(process.argv.slice(2));
  if (!cmd || cmd === '--help' || cmd === '-h' || flags.help) {
    console.log(usage());
    return;
  }
  const level = flags.level ?? 'L4b';
  assertOpenBookLevel(level);

  if (cmd === 'export-source') {
    if (!flags.auto || !flags.out) throw new Error('export-source requires --auto <final-plan.bin> and --out <auto-source.json>');
    const { writeOpenBookAutoSource } = await import('./auto-source.mjs');
    const info = writeOpenBookAutoSource({
      planFile: flags.auto,
      listingFile: flags.listing ?? null,
      outFile: flags.out,
      level,
    });
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  if (cmd === 'inspect' || cmd === 'catalog') {
    const source = await loadSourceFile(flags.auto, { listingPath: flags.listing ?? null, level });
    const filter = {};
    if (flags.wash != null) filter.wash = Number(flags.wash);
    if (flags.session != null) filter.session = Number(flags.session);
    if (flags.stage != null) filter.stage = Number(flags.stage);
    if (flags.kind != null) filter.kind = String(flags.kind);
    if (flags.move != null) filter.move = String(flags.move);
    if (flags.form != null) filter.form = String(flags.form);
    if (flags['brush-group'] != null) filter.brushGroup = String(flags['brush-group']);
    if (flags['graded-only']) filter.gradedOnly = true;
    if (flags.box != null) {
      const box = String(flags.box).split(',').map(Number);
      if (box.length !== 4 || !box.every(Number.isFinite)) throw new Error('--box expects x0,y0,x1,y1');
      filter.boxMm = box;
    }
    const allRows = catalogAutoWashes(source, filter, { level });
    const limit = flags.limit != null ? Number(flags.limit) : allRows.length;
    const rows = allRows.slice(0, limit);
    if (flags.json) {
      console.log(JSON.stringify({ totalMatched: allRows.length, shown: rows.length, sheet: source.sheet, grid: source.grid, washes: rows }, null, 2));
    } else {
      console.log(`Matched ${allRows.length} of ${source.washes.length} Auto washes (showing ${rows.length}; sheet ${source.sheet.widthMm}x${source.sheet.heightMm} mm):`);
      console.log(formatCatalogTable(rows));
    }
    return;
  }

  if (cmd === 'import') {
    if (!flags.spec || !flags.out) {
      throw new Error('import requires --auto <plan>, --spec <request.json>, and --out <script.json>');
    }
    const source = await loadSourceFile(flags.auto, { listingPath: flags.listing ?? null, level });
    const request = JSON.parse(fs.readFileSync(flags.spec, 'utf8'));
    const baseScript = flags.base ? JSON.parse(fs.readFileSync(flags.base, 'utf8')) : null;
    const { script, report } = importAutoToScript({ source, baseScript, request, level });

    const outJson = JSON.stringify(script);
    const gzipBytes = zlib.gzipSync(Buffer.from(outJson)).length;
    report.output = {
      scriptPath: flags.out,
      rawBytes: Buffer.byteLength(outJson),
      gzipBytes,
    };

    if (flags.verify) {
      if (!fs.existsSync(new URL('./auto-source.mjs', import.meta.url)))
        throw new Error('In the session omit --verify and check your choice with ./unpaint plan.');
      const { verifyImportedScript } = await import('./auto-source.mjs');
      const shapes = flags.shapes ? JSON.parse(fs.readFileSync(flags.shapes, 'utf8')) : null;
      let budget = null;
      if (flags.budget) {
        const rawBudget = JSON.parse(fs.readFileSync(flags.budget, 'utf8'));
        budget = rawBudget.budget ?? rawBudget;
      }
      report.verification = verifyImportedScript(script, {
        sheetWidthMm: source.sheet.widthMm,
        shapes,
        budget,
      });
    }

    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, outJson + '\n');

    if (flags.report) {
      fs.mkdirSync(path.dirname(path.resolve(flags.report)), { recursive: true });
      fs.writeFileSync(flags.report, JSON.stringify(report, null, 2) + '\n');
    }

    console.log(JSON.stringify({
      ok: true,
      out: flags.out,
      report: flags.report ?? null,
      counts: report.counts,
      gzipBytes,
      lossCategories: Object.fromEntries(
        Object.entries(report.lossesByCategory).map(([k, v]) => [k, v.passages]),
      ),
      ...(report.verification ? { verification: {
        passages: report.verification.passages,
        sessions: report.verification.sessions,
        compiledStrokes: report.verification.compiledStrokes,
        gzipBytes: report.verification.gzipBytes,
        strokesNotLaid: report.verification.strokesNotLaid.length,
        smallStrokesLaidDry: report.verification.smallStrokesLaidDry.length,
        budgetCheck: report.verification.budgetCheck,
      } } : {}),
    }, null, 2));
    return;
  }

  throw new Error(`unknown command "${cmd}"\n\n${usage()}`);
}

main().catch(err => {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
});
