// One run of fixed rounds for cli.mjs (`--work rounds`): the brief and pictures of the level go out, rounds.mjs holds
// the conversation, the run's own painter compiles each script and paints each look (the same calls an open session's
// looks use, through the render pool when UNPAINT_RENDER=pool), and what the model hands in is painted at full size
// as any session's choice is. Kept in the run folder: author/rounds.json and rounds.md (the transcript), each round's
// raw output (R<n>.out.txt), each look's sheet, and author/folder/ (choice.json, script.json: what the replay level's
// --previous reads). usage.json is written by cli.mjs from the session record made here.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { checkAuthored, preparePacket, gridImage, SCRIPT_PAINTS_MOST } from './author.mjs';
import { nativeGridCrop, sideBySideRegionCrop, TILE_MAX_PX } from './source-tiles.mjs';
import { regionStudies } from './region-studies.mjs';
import { BOX } from '../src/palette/box.mjs';
import { briefFor, levelBlock, levelData, briefRecord, pictureOf } from './brief.mjs';
import { sheetScaleNotes } from './real-size.mjs';
import { readChoice, choiceKind } from './choice.mjs';
import { applyPreparedDrawingPolicy, levelOf } from './levels.mjs';
import { keepSessionFiles } from './kept-files.mjs';
import { runPictures } from './sheet.mjs';
import { tinyTouchWarning, dilutionOverrideWarning } from './plan-data.mjs';
import { runRounds, transcriptText, shapeReuse, stateHash } from './rounds.mjs';
import { roundsAsker } from './rounds-call.mjs';
import { sheetNumbers, sheetLine } from './rounds-sheet.mjs';
import { LOOK_PRICE } from './look-cost.mjs';
import { standInReplies } from './rounds-standin.mjs';
import { namesShapes, resolveNumbered } from './study-shapes.mjs';
import { previousHanded, shapesHandedRounds, autoHandedRounds } from './rounds-levels.mjs';
// the machine's safety stop (elapsed minutes), never the model's budget, which is its own time: at least 180, more
// with UNPAINT_WALL_FLOOR_MINUTES on a machine loaded on purpose with many sessions at once
const WALL_FLOOR = Math.max(180, Number(process.env.UNPAINT_WALL_FLOOR_MINUTES) || 180);

/** The long side, in pixels, of a picture sent in a round, and its JPEG quality: the subject, the traced shapes (their
 * numbers read) and each look's sheet at the most a model reads at full detail; the drawing, the studies and a handed
 * painting, read for place, value and colour, smaller. */
const SENT_PX = TILE_MAX_PX, SENT_PX_REFERENCE = 1280, SENT_QUALITY = 88;
const FULL_DETAIL = new Set(['source.jpg', 'traced-shapes.jpg', 'sheet.jpg']);
const isFullDetail = file => FULL_DETAIL.has(path.basename(file)) || /^source-tile-\d+\.jpg$/.test(path.basename(file)) || path.basename(path.dirname(file)) === 'sees';
const sent = async (image, file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const px = isFullDetail(file) ? SENT_PX : SENT_PX_REFERENCE; await sharp(image).resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: SENT_QUALITY }).toFile(file); return file; };
/** A sent picture's size and scale: native source tiles report their own native px/mm; whole-sheet grids lay 1400 px inside 40 px margins. */
const sizeOf = async (file, widthMm, tile = null) => {
  const m = await sharp(file).metadata();
  if (tile) return { px: [m.width, m.height], pxPerMm: tile.pxPerMm };
  return { px: [m.width, m.height], pxPerMm: +((1400 * m.width / 1480) / widthMm).toFixed(1) };
};
/** The choice a rounds state stands for (its script, and the drawing beside it), as cli.mjs paints choices. */
export function choiceOf(state) {
  const given = state.drawing ?? {};
  // "lines" that change no prepared line and draw none (no rules, no own lines) is no choice of lines
  const d = { ...given, lines: given.lines && (given.lines.rules?.length || given.lines.own?.length) ? given.lines : null };
  const choice = readChoice({ kind: 'script', script: 'script.json', ...(d.lines ? { lines: 'my-lines.json' } : {}), ...(d.medium ? { medium: d.medium } : {}), ...(d.ink ? { ink: d.ink } : {}) });
  if (d.lines) choice.tools.linesEdit = d.lines;
  return choice;
}

/** The plan in numbers as a look's text gives it: the script's own counts and washes, nothing against the subject or a study. */
export function planText(compiled, { hideForms = false } = {}) {
  const s = compiled.summary ?? {};
  const cols = hideForms
    ? 'id | stage | widest brush | strokes | area | how it is laid | what the plan expects on the sheet there | what'
    : 'id | stage | widest brush | strokes | area | how it is laid | what the plan expects on the sheet there | the named forms its strokes cover | what';
  return `YOUR SCRIPT IN NUMBERS: ${s.passages != null ? `${s.passages} passages, ` : ''}${s.washes ?? '?'} washes, ${s.strokes ?? '?'} strokes, widest wash brush ${s.widestBrushMm ?? '?'} mm${s.washesByStage ? `, washes by stage ${s.washesByStage.join('/')}` : ''}${s.dryings != null ? `, ${s.dryings} dryings` : ''}.${tinyTouchWarning(s)}${dilutionOverrideWarning(s)}\n\nEACH PASSAGE, IN PAINTING ORDER (${cols}):\n\n${(compiled.table ?? []).join('\n')}`;
}

async function replayRounds(r, x, dir) {
  const { spec, record, authorFull: author } = r, from = record.author.from;
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const saved = read(path.join(from, 'run.json'));
  const prior = saved.author?.session;
  if (saved.subject?.id !== spec.id || saved.author?.key !== author.key || prior?.work !== 'rounds' || !prior.submitted) {
    throw new Error(`--from: ${from} has no fixed-round hand-in from ${author.key} on ${spec.id}`);
  }
  if (x.level !== prior.level) throw new Error(`--from: the hand-in was made at ${prior.level}; pass --level ${prior.level}`);
  const source = path.join(from, 'author'), folder = path.join(source, 'folder');
  const choice = readChoice(read(path.join(folder, 'choice.json')));
  if (choice.kind !== 'script') throw new Error('--from: expected a fixed-round script hand-in');
  if (choice.tools?.lines) choice.tools.linesEdit = read(path.join(folder, choice.tools.lines));
  const script = checkAuthored(read(path.join(folder, choice.script)), { sheetWidthMm: spec.sheet.widthMm }).script;
  x.guard(r);
  record.author.keptFiles = keepSessionFiles(source, dir);
  for (const file of ['rounds.json', 'rounds.md', 'rounds-prompt.txt']) {
    const original = path.join(source, file);
    if (fs.existsSync(original)) fs.copyFileSync(original, path.join(dir, file), fs.constants.COPYFILE_EXCL);
  }
  for (const key of ['seconds', 'tokens', 'tokensIn', 'tokensOut', 'tokenSplit', 'costUSD', 'budget']) record.author[key] = saved.author[key] ?? null;
  record.author.session = { ...prior, reusedFrom: from };
  const effective = applyPreparedDrawingPolicy(choice, levelOf(prior.level).preparedDrawing ?? true);
  x.say(r, `repainting the kept ${prior.level} script from ${from}`);
  await x.paintChoice(r, { choice: effective, script, edit: null, submitted: prior.submitted });
}

/**
 * `r`: the run (cli.mjs). `x`: what cli.mjs lends: {root, briefFile, looksMost, level, say, guard(r), toolsCheck(r, tools), shapesFile(r), autoOf(r) (level 3: {painting, washes, from}),
 * compile(r, choice, script, plate), look(r, choice, script, plate, at, compiled, ask), paintChoice(r, fin), slot(cli)}.
 */
export async function roundsRun(r, x) {
  const { spec, record, authorFull: author } = r, dir = path.join(record.out, 'author'), W = spec.sheet.widthMm, sheet = { widthMm: W, heightMm: spec.sheet.heightMm };
  fs.mkdirSync(dir, { recursive: true });
  if (record.author.from) return replayRounds(r, x, dir);
  // the one guard, resource management only: the water-step ceiling of the subject (ten times Auto's)
  x.guard(r);
  const pics = await runPictures(record);
  // Level boundaries (Option A, 0.5.1):
  //   L1 (bare): subject alone; no studies, no drawing, no forms, no traced shapes; prepared drawing never laid.
  //   L2 (studiesOnly): subject + 3 colour studies only; no prepared drawing, no forms, no traced shapes; prepared drawing never laid.
  //   L3 (preparedDrawing === 'opt-in'): full packet + Auto, with prepared drawing OFF by default unless script explicitly selects medium or prepared lines.
  const bare = Boolean(x.terms?.noInputs);
  const studiesOnly = Boolean(x.terms?.studiesOnly);
  const allowForms = x.terms?.namedForms ?? !bare;
  const prepDraw = x.terms?.preparedDrawing ?? !bare;
  const only = bare ? ['source.png'] : studiesOnly ? ['source.png', ...(record.studies ?? []).map((_, i) => `study_${i + 1}.png`)] : null;
  const packet = await preparePacket({ dir, root: x.root, run: { ...record, masks: record.masks.receipt && allowForms ? { ...record.masks } : null }, drawingPng: pics.drawing, briefFile: null, formsPicture: false, only });
  const choiceFor = state => applyPreparedDrawingPolicy(choiceOf(state), prepDraw);
  // every picture goes out once, in round 0, and stays in the conversation: recorded as given, never priced
  const images = [], names = [];
  for (const f of packet.files) { const name = `${path.basename(f, '.png')}.jpg`; images.push(await sent(path.join(dir, f), path.join(dir, 'sent', name))); names.push([f, name]); }
  // what the level adds (levels.mjs), each handed once in round 0. No level is handed another level's result; the
  // replay level L4-retry alone is handed the model's own earlier painting to look at and its script as text.
  const data = [], shapesData = [], notes = []; let numbered = null;
  const forms = allowForms ? packet.forms ?? [] : [];
  if (bare) notes.push('Nothing else is given: no drawing, study or list of forms, and nothing is on the sheet before you start. Lines of your own (`lines`) are drawn where you put them.');
  else if (studiesOnly) notes.push('Three colour studies are given for visual value and colour reference. No prepared drawing, named forms, or traced shapes are given, and nothing is on the sheet before you start. Lines of your own (`lines`) are drawn where you put them.');
  else if (prepDraw === 'opt-in') notes.push('The prepared drawing is optional and OFF by default (blank paper). Set `"medium"` to `"pencil"` or `"pen"` (or select lines in `"lines"`) only if you choose to lay it.');
  if (!bare) notes.push(...sheetScaleNotes({ realSize: spec.realSize ?? null, sheet, sourcePx: spec.source?.px ?? null }));
  if (forms.length) data.push({ title: 'The named forms (number. name (kind): box in sheet mm; use #number for one repeated name)', text: forms.map(f => `- ${f.id}. ${f.name} (${f.kind})${f.boxMm ? `: box x ${f.boxMm[0]} to ${f.boxMm[2]}, y ${f.boxMm[1]} to ${f.boxMm[3]} mm` : ''}`).join('\n') });
  if (x.terms?.previous) {
    const prev = previousHanded(x.previous, { subject: spec.id, author: author.key });
    images.push(await sent(await gridImage(prev.painting, W), path.join(dir, 'sent', 'your-previous-painting.jpg'))); names.push(['', 'your-previous-painting.jpg']);
    // which level the previous result is from is the run's named choice ("L4-retry after L2"): replaying old runs only
    data.push({ title: `Your own previous painting of this subject (level ${prev.level})`, text: prev.text }); record.author.previousTry = { from: x.previous, level: prev.level, painting: prev.painting, scriptSha256: prev.sha256 };
    record.author.ladder = `${x.level} after ${prev.level}`; x.say(r, `this is ${record.author.ladder} (a replay of the old ladder): a fresh conversation handed its own ${prev.level} painting and script`);
  }
  if (x.terms?.shapes) {
    numbered = JSON.parse(fs.readFileSync(x.shapesFile(r), 'utf8'));
    const handed = await shapesHandedRounds(numbered, sheet);
    images.push(await sent(await gridImage(handed.picture, W), path.join(dir, 'sent', 'traced-shapes.jpg'))); names.push(['', 'traced-shapes.jpg']);
    shapesData.push({ title: `The traced shapes numbered on the picture (n, colour, area, box x0-x1,y0-y1 in whole mm; ${handed.list.length} of ${numbered.shapes.length}, the smaller ones unnumbered)`, text: handed.list.join('\n') }); record.author.shapesHanded = { shapes: numbered.shapes.length, colour: true, geometry: 'by number: a passage names a shape and the harness lays its outline' };
  }
  // level 3: Auto's plan in numbers and Auto's finished painting as it dried at full size, prepared for this code
  if (x.terms?.autoPlan || x.terms?.auto) {
    const auto = await x.autoOf(r);
    if (!auto?.painting || !auto?.washes) throw new Error(`level ${x.level} hands over Auto's plan and finished painting, and ${!auto?.painting ? 'the painting' : 'the plan'} is not there`);
    images.push(await sent(await gridImage(auto.painting, W), path.join(dir, 'sent', 'auto-painting.jpg'))); names.push(['', 'auto-painting.jpg']);
    notes.push('Auto\'s plan (its washes in numbers, in Level data) and Auto\'s painting are given to read. What you hand in is your own script: Auto\'s plan is not a script and cannot be handed in.');
    data.push({ title: 'Auto\'s plan', text: autoHandedRounds(auto.washes) }); record.author.autoHanded = { plan: true, painting: true, from: auto.from ?? null, paintingSha256: auto.paintingSha256 ?? null, planSha256: auto.planSha256 ?? null };
  }
  const pictures = [];
  for (const [, n] of names) {
    const stem = n.replace(/\.jpg$/, ''), tile = packet.tiles?.[stem] ?? null;
    const [label, what] = pictureOf(n, { medium: record.drawing.medium.split(',')[0], studies: record.studies ?? [], tiles: packet.tiles });
    pictures.push({ name: n, label, what, ...(await sizeOf(path.join(dir, 'sent', n), W, tile)) });
  }
  const brief = briefFor({ sheet, brushes: JSON.parse(fs.readFileSync(path.join(x.root, 'src/planner/config/brushes.json'), 'utf8')).brushes, paints: BOX, paintsMost: SCRIPT_PAINTS_MOST, looksMost: x.looksMost, lookWhole: LOOK_PRICE.half, wallMinutes: x.wallMinutes ?? null,
    given: levelBlock({ level: x.level, pictures, data: [...data, ...shapesData].map(d => d.title.replace(/ \(.*$/, '').toLowerCase()), notes, forms: forms.length > 0 }), data: levelData(data) + levelData(shapesData, 'Data: traced shapes') });
  const text = `${brief.text}\nReply with one JSON object. Give your script, or request a free source zoom first with {"see": [x0, y0, x1, y1]}.`;
  record.author.brief = { ...briefRecord(brief), sent: 'author/rounds-prompt.txt' };
  fs.writeFileSync(path.join(dir, 'rounds-prompt.txt'), text);
  const ask = roundsAsker(author.cli === 'dry' ? { ...author, replies: author.replies ?? standInReplies(sheet, { shapes: Boolean(numbered) }) } : author, { dir, slot: x.slot(author.cli), deny: x.deny?.(r) ?? [] });
  const wallLimitMinutes = x.wallMinutes == null ? null : Math.max(WALL_FLOOR, x.wallMinutes * 3);
  let res;
  x.say(r, `${author.name} starts fixed rounds (${author.cli}; level ${x.level}; no shell, no tools; look budget ${x.looksMost} units; ${images.length} pictures sent once)`);
  try {
    res = await runRounds({
      first: { text, images }, ask, sheet, forms, budget: x.looksMost, ownMinutes: x.wallMinutes, wallMinutes: wallLimitMinutes, stagePause: x.level === 'L3' || x.stagePause === true, say: line => x.say(r, line),
      check: async state => { const script = checkAuthored(numbered && namesShapes(state.script) ? resolveNumbered(state.script, numbered) : state.script, { sheetWidthMm: W }).script, choice = choiceFor(state); if (choice.tools) await x.toolsCheck(r, choice.tools); return script; },
      compile: (state, checked, n) => x.compile(r, choiceFor(state), checked, path.join(dir, 'plans', String(n)), { hideForms: !allowForms }),
      see: async ({ region }, n) => {
        try {
          const crop = await nativeGridCrop(record.subject.sourceAbs, sheet, region.box, { maxSide: SENT_PX, marginMm: null, outline: true, label: `SOURCE: x ${region.box[0]}–${region.box[2]}, y ${region.box[1]}–${region.box[3]} mm` });
          const file = await sent(crop.buffer, path.join(dir, 'sees', `${n}.jpg`));
          const study = bare ? null : await regionStudies(record, region.box);
          const studyImage = study ? await sent(study.buffer, path.join(dir, 'sees', `${n}-studies.jpg`)) : null;
          return { ok: true, image: file, ...(studyImage ? { studyImage, studyRegistered: study.registered } : {}), cropBox: crop.cropBox, px: crop.px, pxPerMm: crop.pxPerMm, stepMm: crop.stepMm };
        } catch (e) { return { ok: false, error: `source zoom could not be returned: ${e.message}` }; }
      },
      look: async (state, checked, compiled, want, n) => {
        const got = await x.look(r, choiceFor(state), checked, path.join(dir, 'look-paints', String(n)), { plan: n, look: n }, compiled, want);
        if (!got.ok) return got;
        // Regions are rendered at native size by cli.mjs, then paired side-by-side with the native source at identical
        // sheet-mm bounds before any display resize. A crop failure returns no image and earns no receipt or look charge.
        try {
          const crop = want.region?.box
            ? await sideBySideRegionCrop({ source: record.subject.sourceAbs, painting: got.painted.painting, sheet, box: want.region.box, maxWidth: SENT_PX, maxHeight: SENT_PX })
            : null;
          const gridded = crop ? crop.buffer : await gridImage(got.painted.painting, W);
          const file = await sent(gridded, path.join(dir, 'looks', String(n), 'sheet.jpg'));
          const images = [file];
          if (want.until != null && got.painted.contactSheet) {
            const contact = crop
              ? (await nativeGridCrop(got.painted.contactSheet, sheet, want.region.box, { marginMm: null, outline: true, label: 'YOUR PAPER AT LAST CONTACT' })).buffer
              : await gridImage(got.painted.contactSheet, W);
            images.push(await sent(contact, path.join(dir, 'looks', String(n), 'stage-contact.jpg')));
          }
          // Measure ONLY the author's dried sheet (never source pixels).
          const numbers = await sheetNumbers(crop ? crop.sheetRawCrop : got.painted.painting);
          const cropNote = crop ? `\nZOOMED SIDE-BY-SIDE REGION CROP (left: native source, right: your dried sheet): x ${crop.cropBox[0]}–${crop.cropBox[2]} mm, y ${crop.cropBox[1]}–${crop.cropBox[3]} mm (${crop.pxPerMm} px/mm, grid every ${crop.stepMm} mm; dashed outline marks the requested box).` : '';
          const drawingFeedback = prepDraw && state.drawing ? compiled.drawingFeedback : null;
          const words = [`${sheetLine(numbers)}${cropNote}${got.stoppedText ? `\n${got.stoppedText}` : ''}`, drawingFeedback, planText(compiled, { hideForms: !allowForms })].filter(Boolean).join('\n\n');
          fs.writeFileSync(path.join(dir, 'looks', String(n), 'numbers.txt'), words + '\n');
          return { ok: true, images, text: words, painted: { ...got.painted, sheetNumbers: numbers, ...(crop ? { cropBox: crop.cropBox, sourceCropBox: crop.sourceCropBox, cropPxPerMm: crop.pxPerMm } : {}) } };
        } catch (e) { return { ok: false, error: `look image could not be returned: ${e.message}` }; }
      },
    });
  } finally { ask.close?.(); }
  const clock = { policy: 'author reply time', authorLimitMinutes: x.wallMinutes ?? null, wallLimitMinutes };
  const budgetReached = res.ended === 'author clock' ? { what: `${x.wallMinutes} minutes of author reply time`, safetyStop: true }
    : res.ended === 'wall clock' ? { what: `${wallLimitMinutes} minutes of elapsed time`, safetyStop: true } : null;
  fs.writeFileSync(path.join(dir, 'rounds.json'), JSON.stringify({ schema: 'unpaint-paint/rounds@1', author: author.key, model: author.id ?? null, cli: author.cli, level: x.level, subject: spec.id, ended: res.ended, failure: res.failure, detailLook: res.detailLook, lookUnits: res.lookUnits, tokens: res.tokens, costUSD: res.costUSD, clock, modelSeconds: res.seconds, wallSeconds: res.wallSeconds, picturesGiven: names.map(([, n]) => n), rounds: res.rounds, looks: res.looks, sees: res.sees }, null, 1) + '\n');
  fs.writeFileSync(path.join(dir, 'rounds.md'), transcriptText(res, { title: `${author.name}, ${spec.id}, level ${x.level}: fixed rounds` }));
  const choice = res.state ? choiceFor(res.state) : null, submitted = choice ? { kind: 'script', what: choiceKind(choice), script: 'script.json', settings: {}, ...(choice.tools ? { tools: { lines: choice.tools.lines, medium: choice.tools.medium, ink: choice.tools.ink } } : {}), hash: stateHash(res.state) } : null;
  if (res.state) {
    // Effective hand-in bundle for exact replay: resolved script (numbered shapes expanded), effective medium,
    // and materialized lines-edit (prepending drop-all rule if opt-in startDropped applied). Raw authored script kept beside it when distinct.
    const folder = path.join(dir, 'folder'); fs.mkdirSync(folder, { recursive: true });
    const resolvedScript = res.checked ?? res.state.script;
    fs.writeFileSync(path.join(folder, 'script.json'), JSON.stringify(resolvedScript, null, 1) + '\n');
    if (res.checked && JSON.stringify(res.state.script) !== JSON.stringify(res.checked)) {
      fs.writeFileSync(path.join(folder, 'raw-script.json'), JSON.stringify(res.state.script, null, 1) + '\n');
    }
    let effectiveLines = choice.tools?.linesEdit ?? null;
    if (effectiveLines && choice.tools?.startDropped) {
      effectiveLines = { ...effectiveLines, rules: [{ where: {}, do: 'drop' }, ...(effectiveLines.rules ?? [])] };
    }
    if (effectiveLines) fs.writeFileSync(path.join(folder, 'my-lines.json'), JSON.stringify(effectiveLines, null, 1) + '\n');
    fs.writeFileSync(path.join(folder, 'choice.json'), JSON.stringify({ kind: 'script', script: 'script.json', ...(effectiveLines ? { lines: 'my-lines.json' } : {}), ...(choice.tools?.medium ? { medium: choice.tools.medium } : {}), ...(choice.tools?.ink ? { ink: choice.tools.ink } : {}) }, null, 1) + '\n');
  }
  const t = res.tokens, reported = t.fresh != null || t.cached != null || t.output != null, total = res.rounds.reduce((a, q) => a + (q.tokensTotal ?? 0), 0);
  Object.assign(record.author, { seconds: res.seconds, tokensIn: reported ? (t.fresh ?? 0) + (t.cached ?? 0) : null, tokensOut: reported ? t.output ?? 0 : null, tokens: reported ? (t.fresh ?? 0) + (t.cached ?? 0) + (t.output ?? 0) : total || null, costUSD: res.costUSD,
    tokenSplit: reported ? { reported: true, freshIn: t.fresh ?? 0, cachedIn: t.cached ?? 0, out: t.output ?? 0, ...(t.cacheWrite != null ? { cacheWriteIn: t.cacheWrite } : {}), ...(t.thinking != null ? { thinking: t.thinking } : {}), from: 'each round\'s own report, added up (rounds.json has them a round)' } : undefined });
  record.author.session = { work: 'rounds', ended: res.ended, detailLook: res.detailLook, level: x.level, ladder: record.author.ladder ?? null, previousLevel: record.author.previousTry?.level ?? null, tryNumber: r.record.author.tryNumber ?? 1, budget: record.author.budget ?? null, budgetReached, looksMost: x.looksMost,
    clock, ownMinutes: +(res.seconds / 60).toFixed(1), wallMinutes: +(res.wallSeconds / 60).toFixed(1), waitMinutes: +(Math.max(0, res.wallSeconds - res.seconds) / 60).toFixed(1),
    lookUnits: res.lookUnits, steps: { taken: res.rounds.length, budget: null, what: 'rounds (model replies)' }, looks: res.looks.filter(l => !l.failed), looksNotPainted: res.looks.filter(l => l.failed).length, sees: res.sees,
    plans: res.rounds.filter(q => q.kind && q.kind !== 'done' && q.kind !== 'look' && q.kind !== 'see').map(q => ({ ok: !q.refused, round: q.round })), turns: res.rounds.length, rounds: res.rounds.map(q => ({ round: q.round, kind: q.kind ?? null, hash: q.hash, seconds: q.seconds, tokens: q.tokens, lookUnits: q.lookUnits, refused: q.refused ?? null, change: q.change ?? null, continuedBy: q.continuedBy ?? null })),
    rewrites: res.rounds.filter(q => q.kind === 'rewrite').length, editRounds: res.rounds.filter(q => q.kind === 'edits').length,
    pictures: { handed: names.map(([, n]) => n), given: 'once, in the first message; they stay in the conversation and are not priced' },
    shapeReuse: res.state ? shapeReuse(res.state.script) : null, submitted, toolCallsTotal: 0, toolCalls: {}, routes: { closed: 'no shell and no tools: the command is called in its print mode for one reply a round (rounds-call.mjs)' } };
  if (res.failure) throw new Error(res.failure);
  x.say(r, `rounds ended (${res.ended}): ${res.rounds.length} replies, ${res.looks.filter(l => !l.failed).length} looks for ${res.lookUnits.spent} of ${res.lookUnits.budget} units, ${Math.round(res.seconds / 60)} min of replies; tokens fresh ${t.fresh ?? '?'}, cached ${t.cached ?? '?'}, output ${t.output ?? '?'}; handed in: ${submitted.what} (${submitted.hash})`);
  await x.paintChoice(r, { choice, script: res.checked, edit: null, submitted });
}
