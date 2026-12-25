// A model author as a working session, not one reply. The model gets a folder of its own outside the repository (the
// locked inputs, the code planner's plan of the subject, the planner's settings, a README of its tools), a shell in
// that folder, and the benchmark's resource budget for one try: a number of looks and of minutes on the wall clock,
// the same for every model and told at the start. Nothing else caps its work: what it uses is measured (usage.mjs).
// A look is a real painting of its present choice: the painter run small on the GPU through drying (look.mjs), shown
// as the dried sheet beside the source and the middle study, with the stages of the painting and each named form
// measured on the dried sheet. What it leaves in choice.json is painted (choice.mjs): the code planner tuned, its
// plan edited, or its own script; nothing changed is exactly the code planner.
//
// What is refused: a file that cannot be read, a request the painter cannot lay (too many paints, a brush not in the
// kit), anything that reaches outside the folder or measures against the subject, and going back to an earlier
// choice more often than allowed (reverts.mjs). A choice that may spoil the painting is laid as written and the
// answer lists it as a warning: a model's mistake reaches the sheet as a mistake.
//
// The model's commands are request files this module answers (./unpaint plan|look|status|wait): the planner itself
// runs here, outside the model's folder. The boundary: the folder holds the input pictures the code planner gets and,
// for the preflight only, the code planner's plan (levels.mjs: no session at any level has auto/, the only choice is the model's
// own script, and a session that hands in none has handed in nothing); a plan is PAINTED, RENDERED or MEASURED against the subject only by a counted look. So a
// free plan call answers with whether it compiled and its counts, nothing else; a look is painted, then written into
// a ledger outside the folder before anything of it is delivered (a painting that failed or left the GPU delivers
// nothing and is no look); the folder is never trusted (no symlink is followed, no request is echoed);
// and the model's shell cannot read the repository, the subject list, the caches or other sessions (seatbelt).
// What this cannot stop: a model drawing its own script's polygons with its own code. Its commands are kept.
import { carriesMachine } from './machine-words.mjs';
import { travelLine } from './hand-travel.mjs';
import { realSizeLine } from './real-size.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { proxyEnv, TOOLS_OPEN } from './session-net.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { readChoice, choiceKind, choiceKey } from './choice.mjs';
import { OWN_SCRIPT_ONLY, applyPreparedDrawingPolicy } from './levels.mjs';
import { needsOf } from './author.mjs';
import { editLine } from '../src/planner/script/plan-edit.mjs';
import { tinyTouchWarning, dilutionOverrideWarning } from './plan-data.mjs';
import { revertCounter, DEFAULT_REVERTS } from './reverts.mjs';
import { readSeen, seenAsk } from './seen.mjs';
import { DEFAULT_LOOK_UNITS, SHOW_ORIGINAL_COST, showCost, readLookAsk, regionBox, lookCost, costLine, scriptInRegion } from './look-cost.mjs';
import { eyesOnlyOf, isOriginal, eyesRule, viewersOf } from './eyes-only.mjs';
import { SEE_MOST, parseSeeAsk } from './source-tiles.mjs';

/**
 * The benchmark's resource budget for one try (one model, one subject, one level), when the command line names none:
 * rendering, in look units (look-cost.mjs: a full look of the whole plan on the whole sheet costs 1), and minutes on
 * the wall clock, looks and planning included. It is set by whoever runs the benchmark, told to the model at the
 * start, and is not a judgment of the work: a session that reaches it is asked to hand in what it has and the run
 * says so. Nothing else caps a session.
 */
export const DEFAULT_LOOKS = DEFAULT_LOOK_UNITS;
/**
 * The most a session may run (minutes): its clock when nothing names one. A benchmark level runs on the levels' own
 * clock, LEVEL_MINUTES (levels.mjs). The grace is the time a session then has to hand in.
 */
export const DEFAULT_WALL_MINUTES = 360, DEFAULT_GRACE_MINUTES = 10;
/**
 * The model's own work is budgeted in steps: its tool calls (shell commands, ./unpaint among them, and file tools),
 * counted from its transcript as it goes, the same on any machine. Cheap; the allowance only guards against a runaway.
 * Past it the session is asked to hand in, and STEP_GRACE steps later it is ended.
 */
export const DEFAULT_STEPS = 1000, STEP_GRACE = 50;
/**
 * Seconds ./unpaint blocks for its answer before it gives up waiting (override via UNPAINT_WAIT_SECONDS). A look is a
 * painting of half a minute to a few, longer on a busy machine: the command blocks until it is painted, so a model never polls
 * (0.6 had it return "still working" after 300s and the models spent 25-110 polling turns a L4 painting). Past this the
 * command says so and `./unpaint wait` takes up the wait. The wait is never the model's time (sessionServer measures it).
 */
export const WAIT_SECONDS = Math.max(50, Number(process.env.UNPAINT_WAIT_SECONDS) || 2700);
/** The shell-tool timeout a command line is started with (ms): longer than ./unpaint's own wait, so the command answers first. */
export const TOOL_TIMEOUT_MS = (WAIT_SECONDS + 300) * 1000;

/** The most a file of the session's folder may hold when this side reads it (bytes). */
const MOST_READ = 4 << 20;
/** An open-book session's bound: its seed is a whole painting of written strokes, and the ceiling allows half as many again. */
export const MOST_READ_OPEN_BOOK = 24 << 20;

/** `rel` inside `dir`, every folder on the way a real folder (no symlink), or a throw. Returns the full path. */
function inside(dir, rel) {
  const parts = String(rel).split('/').filter(Boolean);
  if (!parts.length || parts.some(x => x === '..' || x === '.')) throw new Error('not a path of this folder');
  let at = dir;
  for (const part of parts.slice(0, -1)) { at = path.join(at, part); const st = fs.lstatSync(at, { throwIfNoEntry: false }); if (st && !st.isDirectory()) fs.rmSync(at, { recursive: true, force: true }); if (!st || !st.isDirectory()) fs.mkdirSync(at); }
  return path.join(at, parts.at(-1));
}
/** A file of the session's folder read without trusting it: a plain file with one name, never a link, of bounded size. */
export function safeRead(dir, rel, most = MOST_READ) {
  const file = inside(dir, rel), st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) throw new Error(`there is no file ${rel} in this folder`);
  if (!st.isFile() || st.nlink !== 1) throw new Error(`${rel} must be a plain file of this folder (not a link, not a folder)`);
  if (st.size > most) throw new Error(`${rel} is too large`);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { return fs.readFileSync(fd, 'utf8'); } finally { fs.closeSync(fd); }
}
/** A file written into the session's folder: whatever lies at its name is removed first and no link is followed. */
export function safeWrite(dir, rel, data) {
  const file = inside(dir, rel);
  fs.rmSync(file, { recursive: true, force: true });
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
}
/** JSON read from the folder; what is wrong is said without quoting the file. */
function safeJsonOf(dir, rel, most) {
  const text = safeRead(dir, rel, most);
  try { return { value: JSON.parse(text), text }; } catch { throw new Error(`${rel} is not JSON`); }
}

/** The model's command: a request file in .requests/, then the wait for its answer. POSIX sh, nothing else needed. */
export const UNPAINT_SH = `#!/bin/sh
# ./unpaint status | plan | look [--until STAGE] [--region x0,y0,x1,y1 | --region FORM] | cost [the same] | show PICTURE | see x0,y0,x1,y1 | see FORM | planner [REQUEST.json] | wait
# (README.md says what each returns)
d="$(cd "$(dirname "$0")" && pwd)"; r="$d/.requests"
case "\${1:-}" in
  status|plan|look|cost|show|see|planner) id="$(date +%s)-$$"; printf '%s\\n' "$*" > "$r/$id.tmp" && mv "$r/$id.tmp" "$r/$id.req" && printf '%s\\n' "$id" > "$r/last" ;;
  wait) id="$(cat "$r/last" 2>/dev/null)"; [ -n "$id" ] || { echo "nothing to wait for"; exit 1; } ;;
  *) echo "usage: ./unpaint status | plan | look [--until STAGE] [--region BOX or FORM] | cost [--until STAGE] [--region BOX or FORM] | show PICTURE | see BOX or FORM | planner [REQUEST.json] | wait"; exit 2 ;;
esac
i=0
while [ ! -f "$r/$id.ans" ]; do
  i=$((i+1)); if [ "$i" -gt ${WAIT_SECONDS} ]; then echo "still working after ${Math.round(WAIT_SECONDS / 60)} minutes (the machine is busy). Run: ./unpaint wait   (waiting is not counted in your time)"; exit 0; fi
  sleep 1
done
cat "$r/$id.ans"
`;

const fill = (text, v) => Object.entries(v).reduce((t, [k, x]) => t.replaceAll(k, () => String(x)), text);

/**
 * A brief's text for the level: lines between `<!-- L4 -->` and `<!-- end -->` are kept only when the level hands
 * over the code's plan, lines between `<!-- L2 L3 -->` and `<!-- end -->` only when it does not; the marks go.
 */
export function forLevel(text, codePlan) {
  let keep = null; const out = [];
  for (const line of text.split('\n')) {
    const m = /^<!-- (L4|L2 L3|end) -->\s*$/.exec(line);
    if (m) { if (m[1] === 'end') { if (keep == null) throw new Error('brief: an <!-- end --> with no level before it'); keep = null; } else { if (keep != null) throw new Error('brief: a level mark inside another'); keep = (m[1] === 'L4') === codePlan; } continue; }
    if (keep !== false) out.push(line);
  }
  if (keep != null) throw new Error('brief: a level mark with no <!-- end -->');
  return out.join('\n');
}
/** The choice a session starts from: nothing changed (the code planner's plan), or in every session its own script, still to be written. */
const startChoice = codePlan => (codePlan ? { kind: 'settings', settings: {}, why: '' } : { kind: 'script', script: 'script.json', why: '' });
/** The files of the code's plan in a session's folder (the preflight only). */
const AUTO_FILES = ['auto/settings.json', 'auto/plan.json', 'auto/plan-to-edit.json', 'auto/washes.txt', 'auto/plan.png'];

/**
 * The session's folder, written into `dir`: TASK.md (the prompt), README.md, choice.json, the unpaint command,
 * own-script-brief.md, and for the preflight auto/ (the code planner's plan: its picture alone, its washes as a table and as
 * data, the settings), beside the inputs/ the packet already holds. Nothing here sets a plan against the subject:
 * that is a look. `codePlan`: the level hands over the code's plan and planner (levels.mjs; said by every caller).
 * Without it there is no auto/, the briefs say nothing of the code's plan (forLevel), and choice.json starts as the
 * model's own script, not yet written. `packet` is preparePacket()'s; `auto` {picture: PNG buffer of the plan alone,
 * washesText, plan} (the preflight only); `settings` settingsList() (the preflight only); `forms` [{id, name, kind, boxMm}] with
 * `formsIds` the id map's file, or null. `task`: the level's brief already written (brief.mjs): TASK.md is it as it
 * stands, it names what is handed itself, and no own-script-brief.md is written. Returns {prompt, files}. Nothing of
 * this machine's paths goes into any file.
 */
const PLANNER_DIR = 'planner-tools';
export function writeSession({ dir, packet, sheet, realSize = null, medium, codePlan, plannerTools = false, auto = null, settings = null, forms = null, formsIds = null, looks, wallMinutes, steps = DEFAULT_STEPS, graceMinutes = DEFAULT_GRACE_MINUTES, reverts = DEFAULT_REVERTS, briefFile, readmeFile, handed = [], drawing = null, tools = TOOLS_OPEN, task = null, preparedDrawing = true }) {
  if (typeof codePlan !== 'boolean') throw new Error('session: say whether this level hands over the code\'s plan (codePlan true for the preflight only)');
  if (codePlan && !(auto && settings)) throw new Error('session: the preflight\'s folder holds the code\'s plan and its settings, and none were given');
  if (!codePlan && !plannerTools && (auto || settings)) throw new Error(`session: ${OWN_SCRIPT_ONLY}; it is not started`);
  const mk = d => fs.mkdirSync(path.join(dir, d), { recursive: true });
  const dirs = ['plans', 'looks', 'sees', '.requests'];
  if (codePlan) dirs.unshift('auto');
  else if (plannerTools) dirs.unshift(PLANNER_DIR);
  for (const d of dirs) mk(d);
  const put = (f, text) => fs.writeFileSync(path.join(dir, f), text);
  const ink = /^ink/.test(medium), optIn = preparedDrawing === 'opt-in', v = { TOOLS_NOTE: tools, STEPS_MOST: steps, 'REAL_SIZE_LINE\n': realSizeLine(realSize, sheet) ? `${realSizeLine(realSize, sheet)}\n` : '', SHEET_W: sheet.widthMm, SHEET_H: sheet.heightMm, WALL_MINUTES: wallMinutes, GRACE_MINUTES: graceMinutes, LOOKS_MOST: looks, REVERTS_MOST: reverts, SHOW_COST: SHOW_ORIGINAL_COST, WAIT_MINUTES: Math.round(WAIT_SECONDS / 60), TOOL_MINUTES: Math.round(TOOL_TIMEOUT_MS / 60000),
    DRAWING_NOTE: optIn
      ? `The prepared ${ink ? 'ink' : 'light pencil'} drawing is optional and OFF by default (the sheet starts blank). Set \`"medium": "${ink ? 'pen' : 'pencil'}"\` in \`choice.json\` (or select specific prepared lines in \`"lines"\`) only if you choose to lay it; otherwise the brush makes the shapes on clean paper.`
      : ink ? 'As prepared, the drawing is waterproof ink laid before the washes; it carries the form and the washes go over it. It is offered, not required: laying no drawing (`"medium": "none"` in `choice.json`) is a normal choice, and then the brush makes the shapes on clean paper.' : 'As prepared, the drawing is light pencil laid before the washes; it only places the forms, and the paint carries form, value and edge. It is offered, not required: laying no drawing (`"medium": "none"` in `choice.json`) is a normal choice, and then the brush makes the shapes on clean paper.',
    INPUT_LIST: packet.files.map(f => {
      const tm = /source-tile-(\d+)\.png$/.exec(f);
      if (tm) {
        const info = packet.tiles?.[`source-tile-${tm[1]}`];
        const box = info?.boxMm ? ` (x ${info.boxMm[0]}–${info.boxMm[2]}, y ${info.boxMm[1]}–${info.boxMm[3]} mm)` : '';
        return `- \`${f}\`: SUBJECT TILE ${tm[1]}${info?.total ? `/${info.total}` : ''} at native resolution${box} (to look at only)`;
      }
      return `- \`${f}\`: ${f.includes('source') ? 'the SUBJECT, the picture to paint (to look at only)' : f.includes('drawing') ? 'the opening DRAWING, already on the sheet before any wash' : f.includes('forms') ? 'the NAMED FORMS, each one flat colour' : `STUDY ${/study_(\d)/.exec(f)?.[1]}: 1 guides the broad washes, 2 the connected shadows, 3 the finer forms and accents (to look at only)${codePlan ? '; the code planner reads its washes from these' : ''}`}`;
    }).join('\n') };
  // `task`: the brief already written for the level (brief.mjs), which names what is handed itself; else the brief file filled here
  let prompt = task ?? fill(forLevel(fs.readFileSync(briefFile, 'utf8'), codePlan), v);
  // what the session is handed beside the subject's inputs (a later try: its own previous try; level 4: the automatic
  // painter's painting): each a folder of plain files and a paragraph of the task; never a number
  const pictures = [];
  for (const h of handed) {
    mk(h.folder);
    for (const f of h.files) { const to = path.join(dir, h.folder, f.name); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(f.from, to); fs.chmodSync(to, 0o444); if (f.picture) pictures.push(`${h.folder}/${f.name}`); }
    // what it is handed is read-only: its own copy of each file, which it may read and copy out, never change in place (the originals lie outside its folder, where it cannot write)
    if (!task) prompt += `\n## ${h.title}\n\n${h.words}\n\n${h.files.map(f => `- \`${h.folder}/${f.name}\`: ${f.what}`).join('\n')}\n`;
  }
  if (pictures.length && !task) prompt += `\n${seenAsk(pictures)}\n`;
  put('TASK.md', prompt); put('README.md', fill(forLevel(fs.readFileSync(readmeFile, 'utf8'), codePlan), v));
  if (!task) put('own-script-brief.md', packet.brief);
  put('choice.json', JSON.stringify(startChoice(codePlan), null, 1) + '\n');
  put('unpaint', UNPAINT_SH); fs.chmodSync(path.join(dir, 'unpaint'), 0o755);
  if (codePlan) {
    put('auto/settings.json', JSON.stringify({ note: 'Write a setting into choice.json under "settings" by its "set" name. "now" is the value the code planner\'s plan in this folder was made with.', settings }, null, 1) + '\n');
    put('auto/plan.json', JSON.stringify(auto.plan, null, 1) + '\n'); if (auto.toEdit) put('auto/plan-to-edit.json', JSON.stringify(auto.toEdit, null, 1) + '\n'); put('auto/washes.txt', auto.washesText); fs.writeFileSync(path.join(dir, 'auto/plan.png'), auto.picture);
  } else if (plannerTools) {
    put(`${PLANNER_DIR}/README.md`, `# Shared planner tool (L4)\n\nYou may invoke the shared study planner as a tool while authoring your own \`script.json\`:\n\n1. Write a JSON request file (e.g. \`planner-tools/request.json\`) with \`{"settings": { ... }}\` (optional \`"forms"\` / \`"perForm"\` using the keys in \`planner-tools/settings.json\`).\n2. Run \`./unpaint planner planner-tools/request.json\`.\n3. Read the compiled washes and summary written to \`planner-tools/out/<n>/plan.json\` and \`washes.txt\`.\n\nPlanner tool calls do not spend look units and are not submissions: \`choice.json\` still submits your own painting script (\`"kind": "script"\`).\n`);
    if (settings) put(`${PLANNER_DIR}/settings.json`, JSON.stringify({ note: 'Pass any of these "set" keys in a JSON request to `./unpaint planner <file.json>`. Submissions in choice.json still hand in kind "script".', settings }, null, 1) + '\n');
    if (auto?.plan) put(`${PLANNER_DIR}/plan.json`, JSON.stringify(auto.plan, null, 1) + '\n');
    if (auto?.washesText) put(`${PLANNER_DIR}/washes.txt`, auto.washesText);
  } else {
    // in a session without codePlan or plannerTools, nothing of the code's plan is in the folder
    const told = ['TASK.md', 'README.md', 'own-script-brief.md'].find(f => fs.existsSync(path.join(dir, f)) && /code planner|code's plan|auto\//.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    if (told || AUTO_FILES.some(f => fs.existsSync(path.join(dir, f)))) throw new Error(`session: ${told ? `${told} speaks of the code's plan` : 'the folder holds the code\'s plan'}, and ${OWN_SCRIPT_ONLY}; the session is not started`);
  }
  if (forms && formsIds) { fs.copyFileSync(formsIds, path.join(dir, 'inputs/forms-ids.png')); put('inputs/forms.json', JSON.stringify(forms.map(f => ({ id: f.id, name: f.name, kind: f.kind, boxMm: f.boxMm ?? null })), null, 1) + '\n'); }
  // the drawing's lines, each one a row an author may choose, weight or move after the washes (lines-edit.mjs): `drawing` {listing, picture}
  if (drawing) { mk('drawing'); put('drawing/lines.json', JSON.stringify(drawing.listing) + '\n'); if (drawing.picture) fs.writeFileSync(path.join(dir, 'drawing/all-lines.png'), drawing.picture); }
  for (const f of ['TASK.md', 'README.md', 'own-script-brief.md', ...AUTO_FILES.filter(f => !f.endsWith('.png')), 'inputs/forms.json', 'drawing/lines.json']) {
    if (fs.existsSync(path.join(dir, f)) && carriesMachine(fs.readFileSync(path.join(dir, f), 'utf8'))) throw new Error(`session: ${f} would carry a path or name of this machine; the session is not started`);
  }
  // the pictures that are for looking at, never for code (eyes-only.mjs): the subject, the studies, every handed picture
  return { prompt, pictures, eyesOnly: eyesOnlyOf(packet.files, pictures) };
}

/** The looks already written in a run's ledger (one JSON line a look). The ledger lies outside the model's folder. */
export function ledgerLooks(ledger) {
  if (!fs.existsSync(ledger)) return [];
  return fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.look);
}
/** The showings of a picture already written in a run's ledger: {shown: its file, cost, at, atStart}. */
export function ledgerShowings(ledger) {
  if (!fs.existsSync(ledger)) return [];
  return fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.shown);
}
/** The free native source zooms (`./unpaint see`) already written in a run's ledger: {see, cost: 0, box, cropBox, at}. */
export function ledgerSees(ledger) {
  if (!fs.existsSync(ledger)) return [];
  return fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.see);
}

/** The words beside each command's token split: how it reports them, and what is not reported. */
const SPLIT_FROM = {
  agy: 'agy reports input (fresh), cache_read (cached) and output per response; thinking tokens it reports apart, and its total is input + output',
  claude: 'claude reports input, cache_creation (counted as fresh input, and also shown as cacheWriteIn), cache_read (cached) and output',
  mlx: 'local rapid-mlx via claude reports input, cache_read and output tokens ($0 local inference)',
  codex: 'codex reports input (cached included; fresh = input - cached) and output per turn',
  muse: 'muse keeps input (cached included; fresh = input - cached), output and reasoning tokens per request in its own session log, subagents included; reasoning is shown apart',
};
/** The split of a transcript's tokens, or a plain record that its command did not report one. */
function tokenSplit(cli, split) {
  if (!split) return { reported: false, note: `the ${cli ?? 'model'} transcript reported no token split (fresh input, cached input, output)` };
  return { reported: true, ...split, from: SPLIT_FROM[cli] ?? `as the ${cli} transcript reported them` };
}

/**
 * The answering side of the session: the one broker. `compile(choice, script, n)` plans a checked choice outside the
 * model's folder and resolves {ok, error, summary, rows}; `checkScript(obj)` returns a checked script or throws.
 * `look(choice, script, {plan, look}, edit, compiled, {until, region})` paints a compiled choice for real, small, outside the folder
 * and resolves {ok: true, picture (the dried sheet beside the source and the middle study, PNG), stages (the stage
 * strip, PNG, or null), numbersText, marked, planPicture (the plan's diagram, PNG, or null), painted (what was
 * painted: cells, seconds, backend)} or {ok: false, error}: a painting that failed, or did not stay on the GPU, shows
 * nothing and is no look. `ledger` is a file outside the folder: every request is appended to it, and a look is
 * appended (and synced) once it is painted and BEFORE anything of it is delivered, so a look that fails on the way
 * to the folder is still spent, and a server started again for the same run goes on from the count already there.
 * `keep`: a folder outside the model's folder where each look is kept as it was shown (keep/N/: the choice and its
 * script or edited plan as looked at, the dried sheet, the stages, the numbers). The time a request waits on this
 * side (the planner, a look's painting) is not the model's own, and is measured apart. start() begins polling; stop()
 * ends it and returns the record.
 * The budget (`looks`: look units of rendering, look-cost.mjs; `wallMinutes`, `graceMinutes`) is the benchmark's, for its machines, the same for every model:
 * the wall clock runs from begin(), looks and planning included. When the looks are used a look is not painted; when
 * the minutes are used no look is painted, a plan still is (so the hand-in can be checked), and every answer asks the
 * session to hand in; `graceMinutes` later over() is true and the command is ended. Nothing else stops a session.
 * `reverts`: returns to an earlier choice allowed (reverts.mjs); `startKey`: the fingerprint of the choice the session
 * starts from. `pictures`: handed pictures that each need a line in seen.md before the first plan (seen.mjs).
 * `codePlan`: the level hands over the code's plan and planner (the preflight); without them a plan or a look of anything
 * but the model's own script is refused with OWN_SCRIPT_ONLY (choice.mjs readChoice), and nothing is spent.
 * `eyes` {files: the eyes-only input pictures (eyes-only.mjs), store: a folder outside the model's folder that holds
 * a copy of each at the same path}: the pictures lie in the folder when the session begins (the first showing, free
 * and recorded); a plan or a look that gets as far as the planner puts them away; `./unpaint show FILE` brings one
 * back, written into the ledger first, the original at its price from the same budget as the looks (look-cost.mjs).
 */
export function sessionServer({ dir, openBook = false, codePlan = true, plannerTools = false, preparedDrawing = true, sheet = null, forms = [], looks: most = DEFAULT_LOOKS, wallMinutes = DEFAULT_WALL_MINUTES, ownMinutes = null, graceMinutes = DEFAULT_GRACE_MINUTES, steps: stepsMost = DEFAULT_STEPS, stepsTaken = () => 0, lookSize = 'half', reverts: revertsMost = DEFAULT_REVERTS, startKey = null, pictures = [], eyes = null, compile, look: paintLook, see = null, seeMost = SEE_MOST, keep = null, checkScript, checkPlan = null, checkTools = null, ledger, now = Date.now, everyMs = 400 }) {
  const safeJson = (d, rel) => safeJsonOf(d, rel, openBook ? MOST_READ_OPEN_BOOK : MOST_READ);
  if (!(most > 0) || !(wallMinutes > 0) || !(stepsMost > 0)) throw new Error('session: the budget is a number of look units and of steps, and the safety stop a number of minutes, each above 0');
  const proofs = new Map();
  const proofNote = p => {
    if (!openBook || p.choice.kind !== 'script') return '';
    const full = proofs.get(p.key);
    return full ? ' Whole-sheet proof at look ' + full + '.' :
      ' No whole-sheet proof for this choice. Reserve a full look to check the revised composition.';
  };
  const plans = [], plannerCalls = [], cache = new Map(), painted = new Map(), requests = [], good = new Set(), seen = new Map(), reverts = revertCounter(revertsMost, startKey);
  let t0 = now(), waitMs = 0, busy = false, timer = null, lastGood = null, n = 0, plannerN = 0, pending = null, lastEnd = t0, reached = null, warningsGiven = 0, described = null;
  const note = entry => { const fd = fs.openSync(ledger, 'a'); try { fs.writeSync(fd, JSON.stringify(entry) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
  const used = () => ledgerLooks(ledger).length;
  // rendering spent, in look units: what each look cost when it was painted (a ledger line without a cost is a full look)
  const spent = () => +(ledgerLooks(ledger).reduce((a, l) => a + (l.cost ?? 1), 0) + ledgerShowings(ledger).reduce((a, l) => a + (l.cost ?? 0), 0)).toFixed(2), unitsLeft = () => +Math.max(0, most - spent()).toFixed(2);
  // the model's own time: the clock less every stretch a request of its was waiting on this side (a stretch counted once)
  const ownSeconds = () => Math.round((now() - t0 - waitMs - (pending == null ? 0 : now() - pending)) / 1000);
  const wallSeconds = () => Math.round((now() - t0) / 1000);
  // When ownMinutes is set (e.g. L4: 60 min author time + 180 min hard wall cap), budget author thinking time apart from GPU queue waits.
  const steps = () => stepsTaken() ?? 0, stepsUp = () => steps() >= stepsMost;
  const check = () => {
    if (wallSeconds() >= wallMinutes * 60) reach(`the safety stop (${wallMinutes} ${ownMinutes == null ? 'minutes on the clock' : 'elapsed minutes'})`, true);
    else if (ownMinutes != null && ownSeconds() >= ownMinutes * 60) reach(`the safety stop (${ownMinutes} author minutes)`, true);
    if (stepsUp()) reach(`${stepsMost} steps`);
  };
  // the budget is reached once, by whichever comes first; it is recorded with when, and said in every answer after
  const reach = (what, safetyStop = false) => { if (!reached) { reached = { what, safetyStop, atWallMinutes: +(wallSeconds() / 60).toFixed(1), looks: used(), lookUnits: spent(), steps: steps() }; note({ budgetReached: reached }); } };
  const HAND_IN = 'Hand in what you have now: leave choice.json as your final choice (./unpaint plan still checks that it compiles), write your last message, and stop.';
  const left = () => { const u = used(), r = reverts.record(), k = ledgerShowings(ledger).filter(e => e.cost > 0).length; check();
    const wall = `${Math.floor(wallSeconds() / 60)} of ${wallMinutes}`;
    const time = ownMinutes == null ? `${wall} minutes on the clock` : `${Math.floor(ownSeconds() / 60)} of ${ownMinutes} author minutes (${wall} elapsed minutes)`;
    return `Budget of this try (the benchmark's, the same for every model and machine): ${spent()} of ${most} rendering units spent on ${u} look${u === 1 ? '' : 's'}${k ? ` and ${k} showing${k === 1 ? '' : 's'} of the subject` : ''}, ${steps()} of ${stepsMost} steps (your tool calls) taken, ${r.count} of ${r.allowed} returns to an earlier choice. Plans made: ${plans.length}. Time: ${time}.${reached ? `\nTHE BENCHMARK'S RESOURCE BUDGET IS REACHED (${reached.what}). ${HAND_IN}${reached.safetyStop ? ` The session is ended ${graceMinutes} minutes after the safety stop.` : /steps/.test(reached.what) ? ` The session is ended after ${STEP_GRACE} more steps.` : ''}` : ''}`; };
  /** The handed pictures each described in seen.md, or the words that ask for it. */
  const seenFault = () => {
    if (!pictures.length || described?.ok) return null;
    let text = null; try { text = safeRead(dir, 'seen.md'); } catch { /* not written yet */ }
    described = readSeen(text, pictures);
    return described.ok ? null : `REFUSED, nothing was planned: ${described.missing.length} of the pictures you were handed have no line in seen.md yet (${described.missing.join(', ')}). ${seenAsk(pictures)}`;
  };
  const warned = list => { if (!list?.length) return ''; warningsGiven += list.length; return `\nWARNINGS (${list.length}; each is laid as you wrote it, and is yours to heed or ignore):\n${list.slice(0, 80).map(x => `- ${x}`).join('\n')}\n`; };

  /** The folder's present choice, checked: {choice, script, scriptText, key}. Throws with the reason. */
  function present() {
    let choice = readChoice(safeJson(dir, 'choice.json').value, { codePlan }); let script = null, edit = null, text = '';
    if (choice.kind === 'script') { const got = safeJson(dir, choice.script); text = got.text; script = checkScript(got.value); }
    // an edited plan is checked against the code planner's plan it must be an edit of: {edit, record (what it changes, counted)}
    if (choice.kind === 'plan') { if (!checkPlan) throw new Error('an edited plan cannot be read in this session'); const got = safeJson(dir, choice.plan); text = got.text; edit = checkPlan(got.value); }
    // load lines/forms edit files before applying the level's prepared-drawing policy (Option A opt-in)
    if (choice.tools) {
      if (!checkTools) throw new Error('"lines", "forms" and "perForm" cannot be read in this session');
      const t = choice.tools; if (t.lines) t.linesEdit = safeJson(dir, t.lines).value; if (t.forms) t.formsEdit = safeJson(dir, t.forms).value;
    }
    choice = applyPreparedDrawingPolicy(choice, preparedDrawing);
    let tools = null;
    if (choice.tools && checkTools) tools = checkTools(choice.tools);
    // what the choice was warned of: its own form (choice.mjs), and its tools (session-tools.mjs)
    const warnings = [...(choice.warnings ?? []), ...(tools?.warnings ?? [])];
    const drawn = choice.tools && (choice.tools.lines || choice.tools.medium) ? choice.sets.map(([k]) => k).filter(k => ['drawingorder', 'drawinglast', 'drawinglastmin', 'outlinemedium'].includes(k)) : [];
    if (drawn.length) warnings.push(`your settings name ${drawn.join(', ')}, and your choice also names lines or a medium of your own: the drawing follows your lines and medium, and those settings are not used`);
    return { choice, script, edit, text, tools, warnings, key: choiceKey(choice, text) };
  }

  /** The eyes-only pictures now in the folder are put away: a plan or a look has been asked for. */
  const putAway = () => { for (const f of eyes?.files ?? []) { try { fs.rmSync(inside(dir, f), { force: true }); } catch { /* not there */ } } };
  const lies = f => { try { return fs.lstatSync(inside(dir, f)).isFile(); } catch { return false; } };
  /** `./unpaint show FILE ...`: each named picture brought back into the folder, counted, the original at its price. */
  function show(words) {
    if (!eyes?.files.length) return 'REFUSED: this session has no pictures to show.';
    const list = eyes.files.map(f => `\`${f}\``).join(', '), of = w => eyes.files.find(f => f === w || path.basename(f) === w || path.basename(f, path.extname(f)) === w);
    if (!words.length || words.some(w => !of(w))) return `REFUSED, nothing was shown and nothing was spent: name the picture, as ./unpaint show FILE (one of ${list}).`;
    const said = [];
    for (const f of [...new Set(words.map(of))]) {
      if (lies(f)) { said.push(`\`${f}\` is in your folder already: nothing was spent.`); continue; }
      const cost = showCost(isOriginal(f));
      if (cost > unitsLeft() + 1e-9) { note({ showRefused: f, cost, at: new Date(now()).toISOString() }); said.push(`NOT SHOWN, nothing was spent: showing \`${f}\` costs ${cost} and you have ${unitsLeft()} of ${most} units left.`); continue; }
      // counted before it is delivered, as a look is
      note({ shown: f, cost, at: new Date(now()).toISOString(), atSeconds: ownSeconds() });
      safeWrite(dir, f, fs.readFileSync(path.join(eyes.store, f))); fs.chmodSync(path.join(dir, f), 0o444);
      said.push(`SHOWN: \`${f}\` is in your folder until your next plan or look${cost ? `, cost ${cost} of a unit` : ', free'}. Open it with your image viewer; a program may not read it.`);
    }
    return `${said.join('\n')}\n${left()}`;
  }

  /** `./unpaint see x0,y0,x1,y1 | FORM NAME`: write a free native source crop (image only, 0 look units, capped at `seeMost`). */
  async function seeSource(words) {
    if (!see) return 'REFUSED: source zoom (./unpaint see) is not available in this session.';
    let ask;
    try { ask = parseSeeAsk(words); } catch (e) { return `REFUSED, nothing was shown and nothing was spent: ${e.message}`; }
    const count = ledgerSees(ledger).length;
    if (count >= seeMost) {
      note({ seeRefused: words.join(' '), reason: 'limit reached', at: new Date(now()).toISOString() });
      return `REFUSED, nothing was shown and nothing was spent: you have used all ${seeMost} free source zooms (./unpaint see) for this try.\n${left()}`;
    }
    let region;
    try { region = regionBox(ask, { sheet: sheet ?? { widthMm: Infinity, heightMm: Infinity }, forms }); }
    catch (e) { return `REFUSED, nothing was shown and nothing was spent: ${e.message}`; }
    const num = count + 1;
    let got;
    try { got = await see({ region, n: num }); } catch (e) { got = { ok: false, error: e.message }; }
    if (!got?.ok || !got.buffer) {
      note({ seeFailed: String(got?.error ?? 'source zoom failed').slice(0, 200), box: region.box, at: new Date(now()).toISOString() });
      return `NOT SHOWN, nothing was counted and nothing was spent: ${got?.error ?? 'source zoom could not be created'}\n${left()}`;
    }
    const cropBox = got.cropBox ?? region.box;
    // Counted in the ledger before delivery, as looks and showings are.
    note({ see: num, cost: 0, box: region.box, name: region.name, cropBox, px: got.px ?? null, pxPerMm: got.pxPerMm ?? null, at: new Date(now()).toISOString(), atSeconds: ownSeconds() });
    if (keep) {
      try {
        const at = path.join(path.dirname(keep), 'sees'); fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, `${num}.png`), got.buffer);
        if(got.studyBuffer)fs.writeFileSync(path.join(at,`${num}-studies.png`),got.studyBuffer);
      } catch (e) { note({ fault: `see ${num} not kept outside the folder: ${String(e.message).slice(0, 200)}` }); }
    }
    const rel = `sees/${num}.png`;
    safeWrite(dir, rel, got.buffer); fs.chmodSync(path.join(dir, rel), 0o444);
    const studyRel = `sees/${num}-studies.png`;
    if (got.studyBuffer) { safeWrite(dir,studyRel,got.studyBuffer); fs.chmodSync(path.join(dir,studyRel),0o444); }
    return `SEE ${num} of ${seeMost} (free, 0 units; ${seeMost - num} left): \`${rel}\` holds the native source crop for ${region.name ? `"${region.name}", ` : ''}x ${cropBox[0]}–${cropBox[2]} mm, y ${cropBox[1]}–${cropBox[3]} mm${got.px ? ` (${got.px[0]} x ${got.px[1]} px, ${got.pxPerMm} px/mm${got.stepMm ? `, grid every ${got.stepMm} mm` : ''})` : ''}. Image only; no measurements.${got.studyBuffer ? ` Open ${studyRel} for the supplied study crops on the same full-sheet coordinates.${got.studyRegistered ? ' The second row shows the registered colour changes.' : ' Verified registration was unavailable.'}` : ''} Open it with your image viewer; a program may not read it.\n${left()}`;
  }

  async function callPlanner(words) {
    if (!plannerTools && !codePlan) return 'REFUSED: planner tools (./unpaint planner) are not enabled at this level.';
    if (words.length > 1) return 'REFUSED: usage is ./unpaint planner [REQUEST.json]';
    const unseen = seenFault(); if (unseen) return unseen;
    const rel = words[0] ?? `${PLANNER_DIR}/request.json`;
    let raw;
    try { raw = safeJson(dir, rel).value; } catch (e) { return `REFUSED, nothing was planned: ${e.message}`; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `REFUSED, nothing was planned: ${rel} must be a JSON object with "settings" (and optional "forms" / "perForm")`;
    let choice, tools = null;
    try {
      choice = readChoice({
        kind: 'settings',
        settings: raw.settings ?? {},
        ...(raw.forms != null ? { forms: raw.forms } : {}),
        ...(raw.perForm != null ? { perForm: raw.perForm } : {}),
        ...(raw.lines != null ? { lines: raw.lines } : {}),
        ...(raw.medium != null ? { medium: raw.medium } : {}),
        ...(raw.ink != null ? { ink: raw.ink } : {}),
        ...(raw.drawingStyle != null ? { drawingStyle: raw.drawingStyle } : {}),
        why: typeof raw.why === 'string' ? raw.why : 'planner tool query',
      }, { codePlan: true });
      if (choice.tools) {
        if (!checkTools) throw new Error('"lines", "forms" and "perForm" cannot be read in this session');
        const t = choice.tools;
        if (t.lines) t.linesEdit = safeJson(dir, t.lines).value;
        if (t.forms) t.formsEdit = safeJson(dir, t.forms).value;
      }
      choice = applyPreparedDrawingPolicy(choice, preparedDrawing);
      if (choice.tools && checkTools) tools = checkTools(choice.tools);
    } catch (e) { return `REFUSED, nothing was planned: ${e.message}`; }
    // Apply the same picture rule as ./unpaint plan and ./unpaint look: put eyes-only pictures away before planning.
    putAway();
    const callId = ++plannerN, key = `planner:${choiceKey(choice, '')}`, t1 = now();
    let got = cache.get(key);
    if (!got) {
      try { got = await compile(choice, null, `planner-${callId}`, null); } catch (e) { got = { ok: false, error: e.message }; }
      cache.set(key, got);
    }
    const rec = { n: callId, file: rel, settings: Object.fromEntries(choice.sets), ok: Boolean(got.ok), error: got.ok ? null : got.error, washes: got.summary?.washes ?? null, strokes: got.summary?.strokes ?? null, seconds: got.seconds ?? Math.round((now() - t1) / 1000) };
    plannerCalls.push(rec);
    note({ planner: callId, file: rel, ok: rec.ok, washes: rec.washes, strokes: rec.strokes, at: new Date(now()).toISOString(), atSeconds: ownSeconds() });
    if (!got.ok) return `REFUSED by the planner: ${got.error}\n${left()}`;
    const outDir = `${PLANNER_DIR}/out/${callId}`;
    const rows = got.rows ?? [];
    safeWrite(dir, `${outDir}/plan.json`, JSON.stringify({ request: rel, settings: rec.settings, summary: got.summary, washes: rows }, null, 1) + '\n');
    const table = got.washesText ?? rows.map((w, idx) => `${idx + 1}. stage ${w.stage ?? '?'} ${w.thing ?? w.what ?? ''} (${w.strokes ?? '?'} strokes)`).join('\n') + '\n';
    safeWrite(dir, `${outDir}/washes.txt`, table);
    for (const f of got.toolFiles ?? []) safeWrite(dir, f.rel, f.data);
    const s = got.summary ?? {};
    const line = `${s.passages != null ? `${s.passages} passages, ` : s.shapes != null ? `${s.shapes} shapes, ` : ''}${s.washes ?? '?'} washes, ${s.strokes ?? '?'} strokes`;
    const warnings = [...(choice.warnings ?? []), ...(tools?.warnings ?? [])];
    return `PLANNER ${callId} (${rel}): ${line}. Written to \`${outDir}/plan.json\` and \`${outDir}/washes.txt\` (0 rendering units spent). Use this output to author your own \`script.json\`; \`choice.json\` still submits kind "script".${warned(warnings)}\n${left()}`;
  }

  async function answer(cmd, words = []) {
    if (cmd === 'status') return left();
    check();
    if (cmd === 'show') return show(words);
    if (cmd === 'see') return seeSource(words);
    if (cmd === 'planner') return callPlanner(words);
    // what the look is asked of: the whole painting, or stopped after a stage, or a region (look-cost.mjs)
    const looking = cmd === 'look' || cmd === 'cost'; let ask = { until: null, region: null };
    if (looking) { try { ask = readLookAsk(words); } catch (e) { return `REFUSED, nothing was painted and nothing was spent: ${e.message}`; } }
    else if (words.length) return `REFUSED: ./unpaint ${cmd} takes no further words.`;
    if (cmd === 'look' && reached && !/rendering units/.test(reached.what)) return `NOT PAINTED, no look was counted: the benchmark's resource budget for this try is reached (${reached.what}). This is the benchmark's limit on its machines, not a judgment of your work.\n${left()}`;
    const unseen = seenFault(); if (unseen) return unseen;
    let p; try { p = present(); } catch (e) { return `REFUSED, nothing was planned${cmd === 'look' ? ' and no look was counted' : ''}: ${e.message}`; }
    // `./unpaint cost` is strictly side-effect-free: no reverts counted, no plans registered, no good/lastGood mutation, no pictures put away
    if (cmd === 'cost') {
      let got = cache.get(p.key);
      if (!got) { try { got = await compile(p.choice, p.script, n + 1, p.edit?.edit ?? null); } catch (e) { got = { ok: false, error: e.message }; } if (got.ok) cache.set(p.key, got); }
      if (!got.ok) return `REFUSED by the planner: ${got.error}`;
      let region = null;
      try {
        region = regionBox(ask.region, { sheet: sheet ?? { widthMm: Infinity, heightMm: Infinity }, forms });
        if (region && p.choice.kind !== 'script') throw new Error('a look of a region is painted for your own script only (its passages are written in millimetres, so those in the box can be painted by themselves); the code planner\'s plan and an edited plan are painted whole, or stopped at a stage with --until');
      } catch (e) { return `REFUSED, nothing was painted and nothing was spent: ${e.message}`; }
      if (region) { const inR = scriptInRegion(p.script, region.box); if (!inR.kept) return `REFUSED, nothing was painted and nothing was spent: no passage of your script touches the region ${region.box.join(', ')} mm`; region.passages = inR.kept; region.of = inR.of; }
      const cost = lookCost(got.rows ?? [], { until: ask.until, regionShare: region?.share ?? null, size: region ? 'full' : lookSize });
      const askKey = `${p.key}:${ask.until ?? ''}:${region ? region.box.join(',') : ''}`, costSaid = `${cost.cost} unit${cost.cost === 1 ? '' : 's'} (${ask.until != null ? `stopped after stage ${ask.until}: ${cost.washes} of the plan's ${cost.of} washes` : `the whole plan, ${cost.of} washes`}${region ? `; the region ${region.name ? `"${region.name}", ` : ''}${region.box.join(', ')} mm (${Math.round(region.share * 100)}% of the sheet area; ${region.passages} of your ${region.of} passages touch it)` : ', the whole sheet'})`;
      return `This look would cost ${costSaid}. You have ${unitsLeft()} of ${most} units left. Nothing was painted and nothing was spent.${painted.has(askKey) ? ' (You have already looked at exactly this: looking again renders nothing and costs nothing.)' : ''}\n${left()}`;
    }
    // a return to a choice the session had left is counted; past the allowed number it is refused (reverts.mjs)
    const back = reverts.see(p.key, ownSeconds());
    if (back.refused) return `REFUSED, nothing was planned${cmd === 'look' ? ' and no look was counted' : ''}: this choice is one you planned before and then left, and you have gone back to an earlier choice ${back.count} times, the most this benchmark allows (${revertsMost}). Going back again and again to keep only what a look liked is the one thing a session may not do. Go on from your present work: change it, do not undo it.\n${left()}`;
    // the pictures are put away while the session plans and paints: ./unpaint show brings one back
    putAway();
    const id = ++n, what = choiceKind(p.choice), atSeconds = ownSeconds(), t1 = now();
    let got = cache.get(p.key);
    if (!got) { try { got = await compile(p.choice, p.script, id, p.edit?.edit ?? null); } catch (e) { got = { ok: false, error: e.message }; } cache.set(p.key, got); }
    const entry = { n: id, atSeconds, atWallSeconds: wallSeconds(), seconds: got.seconds ?? Math.round((now() - t1) / 1000), revert: back.revert, what, kind: p.choice.kind, settings: Object.fromEntries(p.choice.sets), script: p.choice.script, plan: p.choice.plan ?? null, edit: p.edit?.record ?? null, tools: p.tools?.record ?? null, why: p.choice.why, key: p.key, ok: got.ok, error: got.ok ? null : got.error, washes: got.summary?.washes ?? null, strokes: got.summary?.strokes ?? null, look: null };
    plans.push(entry);
    if (!got.ok) return `REFUSED by the planner${cmd === 'look' ? ', no look was counted' : ''}: ${got.error}`;
    good.add(p.key); lastGood = { choice: p.choice, script: p.script, edit: p.edit, tools: p.tools, warnings: p.warnings, key: p.key, plan: id };
    // what the choice's tools made of the given drawing and forms, as pictures and data of the author's own (mine/)
    for (const f of got.toolFiles ?? []) safeWrite(dir, f.rel, f.data);
    const s = got.summary, line = `${s.passages != null ? `${s.passages} passages, ` : s.shapes != null ? `${s.shapes} shapes, ` : ''}${s.washes} washes, ${s.strokes ?? '?'} strokes, widest wash brush ${s.widestBrushMm ?? '?'} mm${s.washesByStage ? `, washes by stage ${s.washesByStage.join('/')}` : ''}`;
    // a free plan answers with whether it compiled and its counts: no picture, no colours, no places
    // (the painter's own count of the edit when it applied one: it holds the notes of what was laid the nearest way)
    const er = got.editRecord ?? p.edit?.record ?? null; if (er) entry.edit = er;
    const editSaid = er ? ` Your edit: ${editLine(er)}.${er.notes.length ? `\n${er.notes.length} note${er.notes.length > 1 ? 's' : ''} on it (each was laid the nearest way that can be; change it if that is not what you want):\n${er.notes.slice(0, 60).map(x => `- ${x}`).join('\n')}\n` : ''}` : '';
    entry.warnings = p.warnings.length ? p.warnings : undefined;
    // what this look would cost, from the plan as compiled, before anything is painted
    let cost = null, region = null;
    if (looking) {
      try {
        region = regionBox(ask.region, { sheet: sheet ?? { widthMm: Infinity, heightMm: Infinity }, forms });
        if (region && p.choice.kind !== 'script') throw new Error('a look of a region is painted for your own script only (its passages are written in millimetres, so those in the box can be painted by themselves); the code planner\'s plan and an edited plan are painted whole, or stopped at a stage with --until');
      } catch (e) { return `REFUSED, nothing was painted and nothing was spent: ${e.message}`; }
      // a region look paints the script's passages that touch the box: its cost is the box's share of the sheet area
      if (region) { const inR = scriptInRegion(p.script, region.box); if (!inR.kept) return `REFUSED, nothing was painted and nothing was spent: no passage of your script touches the region ${region.box.join(', ')} mm`; region.passages = inR.kept; region.of = inR.of; }
      // a fixed price by size and share (look-cost.mjs), whatever is in the look: how it paints costs nothing
      cost = lookCost(got.rows ?? [], { until: ask.until, regionShare: region?.share ?? null, size: region ? 'full' : lookSize });
    }
    const askKey = `${p.key}:${ask.until ?? ''}:${region ? region.box.join(',') : ''}`, costSaid = cost ? `${cost.cost} unit${cost.cost === 1 ? '' : 's'} (${ask.until != null ? `stopped after stage ${ask.until}: ${cost.washes} of the plan's ${cost.of} washes` : `the whole plan, ${cost.of} washes`}${region ? `; the region ${region.name ? `"${region.name}", ` : ''}${region.box.join(', ')} mm (${Math.round(region.share * 100)}% of the sheet area; ${region.passages} of your ${region.of} passages touch it)` : ', the whole sheet'})` : '';
    const edited = `${editSaid}${p.tools ? ` ${p.tools.said}${got.toolFiles?.length ? ` See ${got.toolFiles.map(f => f.rel).join(', ')}.` : ''}` : ''}${warned(p.warnings)}${back.revert ? `\nThis is a return to a choice you had left: ${back.count} of ${revertsMost} allowed.` : ''}`;
    // ... and of the strokes too small for a wet bed, before anything is painted (plan-data.mjs tinyTouchWarning)
    const tiny = tinyTouchWarning(s) + dilutionOverrideWarning(s) + (s.erases?.said ?? '');
    if (cmd === 'plan') return `It compiles (${what}): ${line}.${travelLine(s.handTravel)}${edited}${tiny}${proofNote(p)}${costLine(got.rows ?? [], unitsLeft(), lookSize)} Nothing else is shown without a look.\n${left()}`;
    if (cmd === 'cost') return `This look would cost ${costSaid}. You have ${unitsLeft()} of ${most} units left. Nothing was painted and nothing was spent.${painted.has(askKey) ? ' (You have already looked at exactly this: looking again renders nothing and costs nothing.)' : ''}\n${left()}`;
    // the same look of the same choice was rendered already: it is shown again and costs nothing
    const charge = painted.has(askKey) ? 0 : cost.cost;
    if (charge > unitsLeft() + 1e-9) { reach(`${most} rendering units`); return `NOT PAINTED, nothing was spent: this look costs ${costSaid} and you have ${unitsLeft()} of ${most} units left. This is the benchmark's limit on its machines, not a judgment of your work. A look stopped at an earlier stage (--until) or of a region (--region) costs less; ./unpaint cost says what one would cost.\n${left()}`; }
    // a look is the choice painted for real, small: the painter runs outside the folder. A painting that fails, or
    // does not stay on the GPU, shows nothing and is no look. The same choice looked at again is not painted again
    // (and is a look again).
    const look = used() + 1;
    let seenIt = painted.get(askKey);
    if (!seenIt) { try { seenIt = await paintLook(p.choice, p.script, { plan: id, look }, p.edit?.edit ?? null, got, { until: ask.until, region }); } catch (e) { seenIt = { ok: false, error: e.message }; } if (seenIt?.ok) painted.set(askKey, seenIt); }
    if (!seenIt?.ok) { note({ notPainted: String(seenIt?.error ?? 'no painting').slice(0, 300), plan: id, key: p.key }); return `NOT PAINTED, no look was counted: ${seenIt?.error ?? 'the painter gave no painting'}\nYour choice compiles (${what}): ${line}. Ask for the look again, or go on.\n${left()}`; }
    // charged its fixed price, as quoted; its work (sweeps, dryings, water steps, cell-steps) is recorded beside the charge and never charged
    const charged = charge, chargedFrom = `the fixed price of a ${region ? 'full' : lookSize}-size look of ${ask.until != null || region ? 'part of ' : ''}the sheet`;
    // the look is spent before it is delivered: whatever happens to the delivery, it stays spent
    note({ look, cost: charged, quoted: charge, chargedFrom, size: region ? 'full' : lookSize, work: seenIt.painted?.work ?? null, ask: { until: ask.until, region: region ? { box: region.box, name: region.name, sheetShare: +region.share.toFixed(4), passages: region.passages, of: region.of } : null }, estimate: cost, plan: id, atSeconds, at: new Date(now()).toISOString(), what, kind: p.choice.kind, settings: entry.settings, script: p.choice.script, plan: p.choice.plan ?? null, edit: er, tools: p.tools?.record ?? null, key: p.key, marked: seenIt.marked ?? null, painted: seenIt.painted ?? null });
    entry.look = look;
    const folder = `looks/${look}`, t = p.choice.tools, choiceText = JSON.stringify({ kind: p.choice.kind, settings: entry.settings, script: p.choice.script, plan: p.choice.plan ?? null, ...(t ? { lines: t.lines ?? undefined, forms: t.forms ?? undefined, perForm: t.perFormGiven ?? undefined, medium: t.medium ?? undefined, ink: t.ink ?? undefined } : {}), why: p.choice.why }, null, 1) + '\n';
    // kept outside the folder as it was shown, with the choice as it was looked at: what changed between looks is read from here
    if (keep) {
      try {
        const at = path.join(keep, String(look)); fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, 'choice.json'), choiceText); if (p.text) fs.writeFileSync(path.join(at, p.choice.kind === 'script' ? 'script.json' : 'plan-edit.json'), p.text);
        if (t?.linesEdit) fs.writeFileSync(path.join(at, 'lines-edit.json'), JSON.stringify(t.linesEdit)); if (t?.formsEdit) fs.writeFileSync(path.join(at, 'forms-edit.json'), JSON.stringify(t.formsEdit));
        fs.writeFileSync(path.join(at, 'beside.png'), seenIt.picture); if (seenIt.stages) fs.writeFileSync(path.join(at, 'stages.png'), seenIt.stages); fs.writeFileSync(path.join(at, 'numbers.txt'), seenIt.numbersText);
        for (const f of seenIt.files ?? []) fs.writeFileSync(path.join(at, f.name), f.data);
        fs.writeFileSync(path.join(at, 'look.json'), JSON.stringify({ look, plan: id, atSeconds, what, key: p.key, marked: seenIt.marked ?? null, painted: seenIt.painted ?? null }, null, 1) + '\n');
      } catch (e) { note({ fault: `look ${look} not kept outside the folder: ${String(e.message).slice(0, 200)}` }); }
    }
    safeWrite(dir, `${folder}/beside.png`, seenIt.picture); if (seenIt.stages) safeWrite(dir, `${folder}/stages.png`, seenIt.stages); safeWrite(dir, `${folder}/numbers.txt`, seenIt.numbersText);
    if (seenIt.planPicture) safeWrite(dir, `${folder}/plan.png`, seenIt.planPicture);
    // files a level adds to a look (L4b: the catalogued forms the proof lacks)
    for (const f of seenIt.files ?? []) safeWrite(dir, `${folder}/${f.name}`, f.data);
    // its own dried sheet alone, nothing of the subject in it: the one picture of a look a program may read (eyes-only.mjs)
    if (seenIt.sheet) safeWrite(dir, `${folder}/sheet.png`, seenIt.sheet);
    safeWrite(dir, `${folder}/plan.json`, JSON.stringify({ choice: { kind: p.choice.kind, settings: entry.settings, script: p.choice.script, plan: p.choice.plan ?? null }, summary: got.summary, washes: got.rows }, null, 1) + '\n');
    // A cropped or unfinished look cannot guide a whole-sheet revision.
    const proof = openBook && p.choice.kind === 'script' && seenIt.sheet && !region &&
      ask.until == null && !seenIt.stoppedText && !seenIt.painted?.stopped && !seenIt.painted?.region;
    if (proof) {
      safeWrite(dir, `${folder}/script.json`, p.text);
      proofs.set(p.key, look);
    }
    const m = seenIt.marked;
    return `LOOK ${look} (${what}), cost ${charged} unit${charged === 1 ? '' : 's'}${charge ? ` (${chargedFrom})` : ' (looked at before: nothing was rendered)'}, ${unitsLeft()} of ${most} left${seenIt.stoppedText ? `. ${seenIt.stoppedText.split('\n')[0]}` : ''}${region ? `. Only the passages in the region were painted (${seenIt.painted?.regionPassages ?? '?'})` : ''}. PAINTED${seenIt.painted?.cells ? ` ${region ? 'at native size' : 'small'} (${seenIt.painted.cells} cells across${seenIt.painted.fullCells ? ` of the final ${seenIt.painted.fullCells}` : ''})` : ''} and dried: ${line}.${edited}\nOpen ${folder}/beside.png: ${region ? 'zoomed native crops of your painting as it dried, the full-resolution source, and the middle study, left to right, on the same fine millimetre grid' : 'your painting as it dried, the subject and the middle study, left to right, on the same grid'}.${seenIt.stages ? ` Open ${folder}/stages.png: the subject, then the sheet at 10, 25, 50, 75 and 100% of the strokes (the order of the work).` : ''} Read ${folder}/numbers.txt: each named form on the DRIED sheet against the study and against your plan${m ? `; ${m.forms} named forms are marked !! (too dark or too pale)${m.washes ? ` and ${m.washes} washes` : ''}` : ''}. ${folder}/plan.json holds every wash as data${seenIt.planPicture ? `, ${folder}/plan.png the plan as a diagram` : ''}${seenIt.sheet ? `, ${folder}/sheet.png your dried sheet alone (yours to measure with code; beside.png and stages.png are to look at only)` : ''}.${(seenIt.files ?? []).filter(f => f.said).map(f => ` Read ${folder}/${f.name}: ${f.said}.`).join('')}\n${proof ? `This complete look has its script in ${folder}/script.json. Compare the dried result to the original before revising.` : proofNote(p) || 'Step back from it as from the easel, and revise for what you see.'}\n${left()}`;
  }

  async function tick() {
    if (busy) return; busy = true;
    try {
      const req = inside(dir, '.requests/x').slice(0, -2);
      for (const f of fs.readdirSync(req).filter(x => /^[0-9]{1,12}-[0-9]{1,8}\.req$/.test(x)).sort()) {
        const id = f.slice(0, -4);
        // the time a request was asked is when this side first saw it; nothing of the file's own dates is believed
        if (!seen.has(id)) seen.set(id, now());
        const asked = Math.max(lastEnd, seen.get(id)); pending = asked;
        let cmd = 'unreadable', text;
        let words = [];
        try { const line = safeRead(dir, `.requests/${f}`).trim(), [word, ...rest] = /^[A-Za-z0-9 ,.'_/-]{1,300}$/.test(line) ? line.split(/\s+/) : ['']; cmd = ['status', 'plan', 'look', 'cost', 'show', 'see', 'planner'].includes(word) ? word : 'unknown'; words = rest; } catch { /* a request that is a link, a folder or too large is not read */ }
        try { text = cmd === 'unknown' || cmd === 'unreadable' ? 'REFUSED: a request is one of status, plan, look, cost, show, see, planner, written by ./unpaint.' : await answer(cmd, words); } catch (e) { text = `the command failed on this side${cmd === 'look' ? '; if a look was counted it stays counted (./unpaint status says)' : ''}. ${left()}`; note({ fault: String(e.message).slice(0, 300), cmd }); }
        try { fs.rmSync(path.join(req, f), { recursive: true, force: true }); safeWrite(dir, `.requests/${id}.ans.tmp`, text + '\n'); fs.renameSync(path.join(req, `${id}.ans.tmp`), path.join(req, `${id}.ans`)); } catch (e) { note({ fault: `answer not delivered: ${String(e.message).slice(0, 200)}`, cmd }); }
        lastEnd = now(); waitMs += lastEnd - asked; pending = null;
        const entry = { cmd, seconds: Math.round((lastEnd - asked) / 1000), answer: text.split('\n')[0].slice(0, 200) }; requests.push(entry); note({ request: cmd, at: new Date(lastEnd).toISOString(), seconds: entry.seconds, answer: entry.answer });
      }
    } finally { busy = false; }
  }

  return {
    start() { timer = setInterval(() => { tick().catch(() => {}); }, everyMs); }, tick, ownSeconds, wallSeconds, present, looksTaken: used,
    /** The model's command starts now: the clock runs from here (not from when this side was made ready). */
    begin() { t0 = now(); waitMs = 0; lastEnd = Math.max(lastEnd, t0); reached = null;
      // the pictures lie in the folder as the session starts: the first showing of each, free and recorded once
      if (eyes && !ledgerShowings(ledger).some(e => e.atStart)) for (const f of eyes.files.filter(lies)) note({ shown: f, cost: 0, atStart: true, at: new Date(t0).toISOString(), atSeconds: 0 }); },
    /** The safety stop and its minutes to hand in, or the steps and their grace, are used: the command is ended. */
    over: () => { check(); return (ownMinutes != null && ownSeconds() >= (ownMinutes + graceMinutes) * 60) || wallSeconds() >= (wallMinutes + graceMinutes) * 60 || steps() >= stepsMost + STEP_GRACE; },
    /** Whether handing over this choice would be a return to an earlier choice past the allowed number. */
    barred: key => reverts.barred(key),
    async stop() { if (timer) clearInterval(timer); while (busy) await new Promise(r => setTimeout(r, 50));
      // the pictures as described when the session ended (a session that never planned is read here)
      if (pictures.length && !described?.ok) { let text = null; try { text = safeRead(dir, 'seen.md'); } catch { /* none */ } described = readSeen(text, pictures); }
      return { looks: ledgerLooks(ledger), showings: ledgerShowings(ledger), sees: ledgerSees(ledger), plans, plannerCalls, requests, ownSeconds: ownSeconds(), wallSeconds: wallSeconds(), waitSeconds: Math.round(waitMs / 1000), lastGood, good, budgetReached: reached, lookUnits: { spent: spent(), budget: most }, steps: { taken: steps(), budget: stepsMost }, reverts: reverts.record(), warningsGiven, pictures: pictures.length ? { handed: pictures, said: described.said, missing: described.missing } : null }; },
  };
}

/**
 * What is painted when the session has ended: the folder's choice when it is sound and the planner compiled it in
 * this session (`good` holds the keys of the choices that did; a choice that changes nothing is the code planner's
 * plan, which compiled before the session began); else the last choice that compiled, with the reason; else nothing
 * (a failed run). `ended` is 'done' or 'budget reached'. `barred(key)`: the hand-in would be a return past the allowed number.
 * `codePlan` false (every session): there is no code planner's plan to fall back on; a session whose own script was
 * never planned and compiled has handed in nothing, and that is its failure, said so.
 * {choice, script, submitted: {kind, what, settings, script, why, from, note}} or {failure}.
 */
export function finalChoice({ present, lastGood, good = new Set(), ended, barred = () => false, codePlan = true }) {
  const say = (c, from, note) => ({ kind: c.choice.kind, what: choiceKind(c.choice), settings: Object.fromEntries(c.choice.sets), script: c.choice.script, plan: c.choice.plan ?? null, edit: c.edit?.record ?? null,
    ...(c.choice.tools ? { tools: { lines: c.choice.tools.lines, forms: c.choice.tools.forms, perForm: c.choice.tools.perFormGiven, ...(c.choice.tools.medium ? { medium: c.choice.tools.medium } : {}), ...(c.choice.tools.ink ? { ink: c.choice.tools.ink } : {}), record: c.tools?.record ?? null } } : {}), ...(c.warnings?.length ? { warnings: c.warnings } : {}), why: c.choice.why, from, note });
  const cut = ended === 'done' ? null : 'the session reached the benchmark\'s resource budget and was ended';
  let p = null, why = null;
  try { p = present(); } catch (e) { why = e.message; }
  // the one hard rule: a hand-in that goes back to an earlier choice past the allowed number is not taken
  if (p && barred(p.key)) { why = 'it goes back to an earlier choice, and the session had already gone back as often as this benchmark allows'; p = null; }
  if (p && (good.has(p.key) || (codePlan && p.choice.kind === 'settings' && !p.choice.sets.length && !p.choice.tools))) return { choice: p.choice, script: p.script, edit: p.edit?.edit ?? null, submitted: say(p, 'choice.json as the session left it', cut) };
  if (p) why = 'it was never planned, so it is not known to compile';
  else if (!why) why = 'it could not be read';
  if (lastGood) return { choice: lastGood.choice, script: lastGood.script, edit: lastGood.edit?.edit ?? null, submitted: say(lastGood, `the last choice that compiled (plan ${lastGood.plan})`, `the final choice.json was not taken: ${why}${cut ? `; ${cut}` : ''}`) };
  if (!codePlan) return { failure: `nothing handed in: the session's final choice.json was not taken and no script of its own had compiled (${why}); at no level does anything stand in for it`, nothingHandedIn: true };
  return { failure: `the session's final choice.json was not taken and no earlier choice had compiled: ${why}` };
}

/** The environment a model's command is started with: what a command line needs and its own keys, nothing else of this session. */
export function cleanEnv(env = process.env) {
  const keep = /^(HOME|USER|LOGNAME|PATH|SHELL|TERM|LANG|LC_[A-Z]+|TMPDIR|ANTHROPIC_API_KEY|ANTHROPIC_BASE_URL|OPENAI_API_KEY|OPENAI_BASE_URL|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_[A-Z_]+|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/;
  return Object.fromEntries(Object.entries(env).filter(([k]) => keep.test(k)));
}

const q = s => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
/** The user's own cache folder (macOS: DARWIN_USER_CACHE_DIR, beside the temporary folder), as a list: none elsewhere. */
export function userCacheDir() {
  if (process.platform !== 'darwin') return [];
  try { const d = execFileSync('/usr/bin/getconf', ['DARWIN_USER_CACHE_DIR'], { encoding: 'utf8' }).trim(); return d ? [fs.realpathSync(d)] : []; } catch { return []; }
}
/**
 * zsh writes a here document to a temporary file named by its TMPPREFIX (/tmp/zshXXXXXX), not under TMPDIR: a session
 * whose temporary folder is its own (isolated) cannot write /private/tmp, and every `cat <<EOF` in its shell fails with
 * "can't create temp file for here document". These files only, by name, are allowed (bash and sh keep theirs under TMPDIR).
 */
const ZSH_HEREDOC = '(regex #"^/private/tmp/zsh[A-Za-z0-9]+$")';
/**
 * A seatbelt profile (macOS sandbox-exec) for a model's whole process tree: it may not read `deny` (the repository,
 * the subject list, the caches, other sessions), may write only under `write`, and reaches the network only on
 * port 443 (its own service). Later rules win, so `cwd`, the session's own folder, is allowed again after the denials.
 * `local`: the command talks to its own helper over this machine's loopback, and runs its shell on a pseudo-terminal.
 * `eyes` {pictures, viewers}: the pictures of the folder only a viewer may read (eyes-only.mjs eyesRule).
 */
export function seatbelt({ deny, write, cwd, ownDirs = [], local = false, gated = false, readable = [], hidden = [], metadata = [], eyes = null }) {
  // hidden: folders nothing may list or read (the home folder, other users, other volumes), save what is read again after
  // them: its own folder, `ownDirs` (this session's isolated HOME/CODEX_HOME/TMPDIR), `readable` and `write`
  // gated: nothing goes out but to this machine's loopback, where the session's gate (session-net.mjs) passes the
  // model's own service only; readable: folders read again after the denials (the toolbox's Python)
  // other sessions' folders, by name: a working session's (unpaint-session-), its isolated home (unpaint-iso-), a level 1 attempt's (unpaint-bench-), a round's (unpaint-rounds-) and a one-reply author's (unpaint-author-)
  const closedOff = `(deny file-read* file-write* ${deny.map(d => `(subpath ${q(d)})`).join(' ')} (regex #"/unpaint-session-") (regex #"/unpaint-bench-") (regex #"/unpaint-iso-") (regex #"/unpaint-rounds-") (regex #"/unpaint-author-"))`;
  return ['(version 1)', '(allow default)',
    '(deny file-write*)', `(allow file-write* ${write.map(d => `(subpath ${q(d)})`).join(' ')} (literal "/dev/null") (literal "/dev/dtracehelper") (regex #"^/dev/tty"))`,
    closedOff,
    // (the temporary folders are read again after the hidden ones, and other sessions live in them: the denials are said
    // again after that, or a later rule would open what an earlier one closed)
    ...(hidden.length ? [`(deny file-read* ${hidden.map(d => `(subpath ${q(d)})`).join(' ')})`, `(allow file-read* ${write.map(d => `(subpath ${q(d)})`).join(' ')})`, closedOff] : []),
    `(allow file-read* file-write* (subpath ${q(cwd)}))`, ...ownDirs.map(d => `(allow file-read* file-write* (subpath ${q(d)}))`), ...readable.map(d => `(allow file-read* (subpath ${q(d)}))`), ...metadata.map(d => `(allow file-read-metadata (literal ${q(d)}))`),
    '(deny network*)', ...(gated ? ['(allow network-outbound (remote ip "localhost:*"))'] : ['(allow network-outbound (remote tcp "*:443") (remote udp "*:53") (remote tcp "*:53") (literal "/private/var/run/mDNSResponder"))', '(allow network-inbound (local udp "*:*"))']), '(allow system-socket)',
    ...(local ? ['(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))', '(allow pseudo-tty)', '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$"))'] : []),
    // eyes: {pictures, viewers}: the session's pictures are read by the model command's own program only (eyes-only.mjs); last, so it wins
    ...(eyes ? eyesRule({ cwd, pictures: eyes.pictures, viewers: eyes.viewers }) : []),
  ].join('\n');
}

/**
 * The command that starts `author` as a working session with a shell in `cwd`. `deny`: folders nothing of the
 * session may read (the repository and its worktrees, the subject list, the caches). {cmd, args, env, unset, closed:
 * what holds the session in its folder, in words}.
 * claude: its own sandbox for the shell and Read rules for its file tools. codex: its own sandbox cannot deny a read
 * and seatbelt profiles do not nest, so the whole command runs under this module's profile with its own switched off.
 * agy: the same profile (its own permission prompts off inside it), with loopback and a pseudo-terminal allowed: it
 * talks to a helper of its own on localhost and runs its shell on a pty. muse: the same profile, its own sandbox and
 * prompts off inside it; its transcript is the log it keeps (`log`, transcriptFile). With a `gate` (session-net.mjs)
 * each of the four is let out only through it and sees of the home folder only what it needs to sign in and run.
 */
// The pictures a session is handed at its start, as one stream-json user message (the prompt, then each picture as
// base64): the claude command's way to receive them, as rounds-call.mjs gives them at L1-L3 and codex receives -i.
const MEDIA = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
export function inlineMessage(prompt, images) {
  const content = [{ type: 'text', text: prompt }, ...images.map(f => ({ type: 'image', source: { type: 'base64', media_type: MEDIA[path.extname(f).toLowerCase()] ?? 'image/png', data: fs.readFileSync(f).toString('base64') } }))];
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}
// agy has no picture flag: it is asked to open each one first, in the words rounds-call.mjs uses at L1-L3
export function openFirstLine(images, cwd) {
  return images.length ? `\n\nBefore anything else, open each of these pictures directly with your file tool and look at it: ${images.map(f => `\`${path.relative(cwd, f)}\``).join(', ')}.` : '';
}

export function sessionCall(author, { prompt, cwd, deny = [], images = [], home = os.homedir(), tmp = os.tmpdir(), sessionHome = null, gate = null, toolbox = null, eyesOnly = null, findViewers = viewersOf }) {
  const real = d => { try { return fs.realpathSync(d); } catch { return d; } }, all = [...new Set(deny.flatMap(d => [d, real(d)]))];
  // Per-session isolated tmp/home dir (outside cwd so dotfiles never pollute the session record or anti-cheat scan).
  // Kept in ownDirs so it is allowed AFTER closedOff denies all other /unpaint-iso-* and /unpaint-session-* folders.
  const isoHome = sessionHome ? real(sessionHome) : null;
  const isoTmp = isoHome ? path.join(isoHome, 'tmp') : null;
  if (isoTmp) fs.mkdirSync(isoTmp, { recursive: true });
  const ownDirs = isoHome ? [isoHome] : [];
  // with its own temporary folder a session writes there and in its folder, not in the shared temporary folder
  // where every other session's folder lies (0.6: Opus wrote ../unpaint-gen beside its own folder); the user's
  // cache folder stays writable for the programs' own caches. zsh keeps its here-documents under TMPPREFIX.
  const writeTmp = isoTmp ? [isoTmp, ...userCacheDir()] : [real(tmp), '/private/tmp', '/private/var/folders'];
  const tmpEnv = isoTmp ? { TMPDIR: isoTmp, TMPPREFIX: path.join(isoTmp, 'zsh') } : {};
  // eyesOnly: the folder's pictures that are for looking at (eyes-only.mjs): under a profile of this harness only the
  // model command's own program reads them. A command that is not installed has no viewer to name: it is not started.
  const eyes = eyesOnly ? { pictures: eyesOnly, viewers: findViewers(author.cli) } : null;
  const HELD = eyes ? '; its pictures (the subject, the studies, an earlier painting, a look\'s pictures) are read by the model command\'s own program only, to look at: every other program is refused them' : '';
  if ((author.cli === 'claude' || author.cli === 'mlx') && gate) {
    const isMlx = author.cli === 'mlx';
    // started by its real path: the profile hides the links in the home folder that lead to it, and the bare name then finds
    // another installed copy, which the eyes-only rule does not know as the viewer and refuses every picture
    const bin = (() => { try { return real(execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim()); } catch { return null; } })();
    if (!bin) throw new Error('the `claude` command\'s own program cannot be found, so it cannot be told from another copy of it; the session is not started');
    const signIn = isMlx ? [] : [path.join(home, 'Library', 'Keychains')];
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    const claudeScratch = `/private/tmp/claude-${uid}/${real(cwd).replace(/[^A-Za-z0-9]/g, '-')}`;
    if (process.platform === 'darwin' && fs.existsSync('/private/tmp')) { try { fs.mkdirSync(claudeScratch, { recursive: true }); } catch {} }
    const claudeOwn = [...ownDirs, claudeScratch];
    const claudeExtra = `(allow file-read* file-write* (regex #"^/private/tmp/claude-[0-9a-f]+-cwd$") ${ZSH_HEREDOC})`;
    const profile = seatbelt({ deny: all, write: [...new Set([...writeTmp, claudeScratch])], cwd: real(cwd), ownDirs: claudeOwn, local: true, gated: true, eyes,
      readable: [...new Set([...(toolbox?.readable ?? []), ...(bin ? [path.dirname(bin)] : []), ...signIn])], hidden: [...new Set([home, real(home), '/Users', '/Volumes'])], metadata: [path.join(home, '.local', 'bin'), path.join(home, '.local', 'bin', 'claude'), home] }) + '\n' + claudeExtra;
    const settings = { sandbox: { enabled: false }, permissions: { deny: all.map(d => `Read(/${d}/**)`) } };
    const mlxEnv = isMlx ? {
      ANTHROPIC_BASE_URL: process.env.RAPID_MLX_URL ?? 'http://127.0.0.1:7659',
      ANTHROPIC_AUTH_TOKEN: 'rapid-mlx',
      ANTHROPIC_API_KEY: 'rapid-mlx',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    } : {};
    return { cmd: 'sandbox-exec', env: { ...tmpEnv, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', BASH_DEFAULT_TIMEOUT_MS: String(TOOL_TIMEOUT_MS), BASH_MAX_TIMEOUT_MS: String(TOOL_TIMEOUT_MS), DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ...proxyEnv(gate.url), ...mlxEnv, ...(toolbox?.env ?? {}) }, unset: [], profile, ...(isMlx ? { serial: true } : {}), gated: true, signIn, scratch: [claudeScratch, ...(isoTmp ? [isoTmp] : [])],
      stdin: images.length ? inlineMessage(prompt, images) : undefined,
      args: ['-p', profile, bin, '-p', ...(images.length ? ['--input-format', 'stream-json'] : [prompt]), '--model', author.id, ...(author.effort && !isMlx ? ['--effort', author.effort] : []), '--allowedTools', 'Read Write Edit Glob Grep Bash', '--dangerously-skip-permissions', '--settings', JSON.stringify(settings), '--setting-sources', 'project', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'],
      probe: file => ({ cmd: 'sandbox-exec', args: ['-p', profile, '/bin/cat', file] }),
      closed: `the whole command runs under a seatbelt profile of this harness (its own sandbox off): nothing of the home folder can be listed or read but its program${isMlx ? '' : ` and the login keychain (${SIGN_IN_EXPOSURE})`}, it writes only in its folder and temporary folders, and reaches only this machine's loopback${isMlx ? ' (local rapid-mlx only, zero internet)' : ', where a gate passes its own service\'s hosts and refuses every other'} (its own permission prompts are off inside the profile)${HELD}`, eyesHeld: Boolean(eyes) };
  }
  if (author.cli === 'claude' || author.cli === 'mlx') {
    const isMlx = author.cli === 'mlx';
    const settings = { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false }, permissions: { deny: all.map(d => `Read(/${d}/**)`) } };
    const mlxEnv = isMlx ? { ANTHROPIC_BASE_URL: process.env.RAPID_MLX_URL ?? 'http://127.0.0.1:7659', ANTHROPIC_AUTH_TOKEN: 'rapid-mlx', ANTHROPIC_API_KEY: 'rapid-mlx', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' } : {};
    return { cmd: 'claude', env: { ...tmpEnv, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', BASH_DEFAULT_TIMEOUT_MS: String(TOOL_TIMEOUT_MS), BASH_MAX_TIMEOUT_MS: String(TOOL_TIMEOUT_MS), ...mlxEnv }, unset: [], ...(isMlx ? { serial: true } : {}),
      stdin: images.length ? inlineMessage(prompt, images) : undefined,
      args: ['-p', ...(images.length ? ['--input-format', 'stream-json'] : [prompt]), '--model', author.id, ...(author.effort && !isMlx ? ['--effort', author.effort] : []), '--allowedTools', 'Read Write Edit Glob Grep Bash', '--settings', JSON.stringify(settings), '--setting-sources', 'project', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'],
      probe: null, eyesHeld: false, closed: 'its shell runs in the command\'s own sandbox (writes only in its folder, network held to the command\'s allowed hosts) and neither its shell nor its file tools can read the repository, the subject list, the caches or other sessions' };
  }
  if (author.cli === 'codex') {
    // When sessionHome is given, isolate CODEX_HOME to a fresh dir holding ONLY auth.json so earlier Codex transcripts cannot be read.
    const codex = (() => { try { return real(execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim()); } catch { return null; } })();
    let own = path.join(home, '.codex');
    const codexEnv = {};
    if (isoHome) {
      own = path.join(isoHome, 'codex');
      fs.mkdirSync(own, { recursive: true });
      const srcAuth = path.join(home, '.codex', 'auth.json');
      if (fs.existsSync(srcAuth)) fs.copyFileSync(srcAuth, path.join(own, 'auth.json'));
      codexEnv.CODEX_HOME = own;
    }
    const signIn = gate ? [own] : [];
    const profile = seatbelt({ deny: all, write: [...new Set([own, ...writeTmp])], cwd: real(cwd), ownDirs, gated: Boolean(gate), eyes,
      readable: gate ? [...new Set([...(toolbox?.readable ?? []), ...(codex ? [codex] : [])])] : [], hidden: gate ? [...new Set([home, real(home), '/Users', '/Volumes'])] : [], metadata: gate ? [...(codex ? [path.dirname(codex)] : []), home] : [] })
      // its shell is zsh (`/bin/zsh -lc`): the here-document files zsh keeps in /private/tmp, as claude's profile allows them
      + `\n(allow file-read* file-write* ${ZSH_HEREDOC})`;
    return { cmd: 'sandbox-exec', env: { ...tmpEnv, ...codexEnv, ...(gate ? proxyEnv(gate.url) : {}), ...(toolbox?.env ?? {}) }, unset: [], profile, gated: Boolean(gate), signIn,
      args: ['-p', profile, 'codex', 'exec', '--json', '-m', author.id, ...(author.effort ? ['-c', `model_reasoning_effort="${author.effort}"`] : []), ...(gate ? ['--ignore-user-config', '-c', 'analytics.enabled=false'] : []), '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '--ephemeral', '-C', cwd, ...images.flatMap(f => ['-i', f]), '--', prompt],
      probe: file => ({ cmd: 'sandbox-exec', args: ['-p', profile, '/bin/cat', file] }),
      closed: `the whole command runs under a seatbelt profile of this harness: it cannot read the repository, the subject list, the caches or other sessions, writes only in its folder, its own settings folder and temporary folders, and ${gate ? `nothing else of the home folder can be listed or read (its settings folder holds its sign-in: ${SIGN_IN_EXPOSURE}); it reaches only this machine's loopback, where a gate passes its own service's hosts and refuses every other (no downloads, no installs)` : 'reaches the network on port 443 only'} (the command's own sandbox is off: two do not nest)${HELD}`, eyesHeld: Boolean(eyes) };
  }
  if (author.cli === 'muse') {
    // Isolate HOME + XDG_DATA_HOME to sessionHome (outside cwd): skips personal ~/.agents/skills EPERM, keeps dotfiles out of cwd,
    // and prevents reading earlier Muse session transcripts while keeping ~/.config/muse + Keychains for sign-in.
    const own = museFiles(home), id = crypto.randomUUID(), signIn = gate ? own.signIn : [];
    const museDataRoot = isoHome ? path.join(isoHome, 'data') : path.join(home, '.local', 'share');
    const museSessions = path.join(museDataRoot, 'muse', 'sessions');
    let museConfigDir = path.join(home, '.config');
    if (isoHome) {
      fs.mkdirSync(museSessions, { recursive: true });
      // Copy only Muse's auth/settings files into isoHome/.config/muse so sessions never share live ~/.config/muse state
      const dstCfg = path.join(isoHome, '.config', 'muse');
      fs.mkdirSync(dstCfg, { recursive: true });
      for (const fn of ['auth.json', 'settings.json', 'trust.json']) {
        const srcF = path.join(home, '.config', 'muse', fn);
        if (fs.existsSync(srcF)) fs.copyFileSync(srcF, path.join(dstCfg, fn));
      }
      museConfigDir = path.join(isoHome, '.config');
      // Symlink ~/Library/Keychains into isoHome so macOS Keychain lookup works under isolated HOME without exposing ~/.agents/skills
      fs.mkdirSync(path.join(isoHome, 'Library'), { recursive: true });
      const kcLink = path.join(isoHome, 'Library', 'Keychains');
      if (!fs.existsSync(kcLink)) fs.symlinkSync(path.join(home, 'Library', 'Keychains'), kcLink);
    }
    const museWrite = isoHome ? [isoHome] : own.write;
    const museEnv = isoHome
      ? { ...own.env, HOME: isoHome, XDG_CONFIG_HOME: museConfigDir, XDG_DATA_HOME: museDataRoot }
      : { ...own.env };
    const profile = seatbelt({ deny: all, write: [...new Set([...museWrite, ...writeTmp])], cwd: real(cwd), ownDirs, local: true, gated: Boolean(gate), eyes,
      readable: gate ? [...new Set([...(toolbox?.readable ?? []), ...own.readable])] : [], hidden: gate ? [...new Set([home, real(home), '/Users', '/Volumes'])] : [], metadata: gate ? own.metadata : [] });
    return { cmd: 'sandbox-exec', env: { ...tmpEnv, ...museEnv, ...(gate ? proxyEnv(gate.url) : {}), ...(toolbox?.env ?? {}) }, unset: [], profile, gated: Boolean(gate), signIn,
      // its transcript is not its output: it is the log it keeps under its isolated data folder, in a folder named for the session
      log: { root: museSessions, id },
      args: ['-p', profile, 'muse', 'exec', '--json', '--model', author.id, ...(author.effort ? ['--effort', author.effort] : []), '--contributor-mode', 'off', '--no-foreign-personal-context', '--disable-web-tools', '--disable-reminders', '--disable-request-user-input', '--disable-approval', '--disable-sandbox', '--workspace', cwd, '--session-id', id, prompt],
      probe: file => ({ cmd: 'sandbox-exec', args: ['-p', profile, '/bin/cat', file] }),
      closed: `the whole command runs under a seatbelt profile of this harness (its own sandbox and permission prompts off inside it): neither its shell nor its file tools can read the repository, the subject list, the caches or other sessions, it writes only in its folder, its own isolated session folder and temporary folders, and ${gate ? `of the home folder reads only its config, its program and the login keychain (${SIGN_IN_EXPOSURE}); it reaches only this machine's loopback, where a gate passes its own service's hosts and refuses every other (no downloads, no installs)` : 'reaches the network on port 443 and this machine\'s loopback only'}${HELD}`, eyesHeld: Boolean(eyes) };
  }
  if (author.cli === 'agy') {
    // with a gate (session-net.mjs) its network is the gate's: the model's service only; with a toolbox, its Python is on PATH and installs are answered by shims
    // closed (a gate): nothing of the home folder, other users or other volumes can be listed or read, but its own
    // program, its settings folder and the toolbox
    const agy = (() => { try { return real(execFileSync('/usr/bin/which', ['agy'], { encoding: 'utf8' }).trim()); } catch { return null; } })();
    // its sign-in (accepted exposure, SIGN_IN_EXPOSURE): its handle in Application Support and the login keychain; its own folder seen, not listed
    const signIn = gate ? [path.join(home, 'Library', 'Application Support', 'antigravity'), path.join(home, 'Library', 'Keychains')] : [];
    const readable = [...(toolbox?.readable ?? []), ...(gate && agy ? [agy] : []), ...signIn];
    const agyDeny = [...all, path.join(home, '.gemini', 'antigravity-cli', 'conversations'), path.join(home, '.gemini', 'antigravity', 'conversations')];
    // its own home (with isoHome): ~/.gemini holds every earlier conversation's summaries, its memories ("brain") and
    // history; the session gets a home of its own holding only its sign-in and program files (linked, read-only to it)
    let agyHome = null, agyWrite = [path.join(home, '.gemini')];
    if (isoHome) {
      agyHome = path.join(isoHome, 'agy-home'); const src = path.join(home, '.gemini', 'antigravity-cli'), dst = path.join(agyHome, '.gemini', 'antigravity-cli');
      fs.mkdirSync(path.join(dst, 'conversations'), { recursive: true });
      for (const f of ['antigravity-oauth-token', 'bin', 'builtin', 'installation_id']) { const p = path.join(src, f); if (fs.existsSync(p) && !fs.existsSync(path.join(dst, f))) { fs.symlinkSync(p, path.join(dst, f)); readable.push(p); } }
      for (const f of ['settings.json', 'jetski_state.pbtxt']) { const p = path.join(src, f); if (fs.existsSync(p)) fs.copyFileSync(p, path.join(dst, f)); }
      const lib = path.join(agyHome, 'Library'), as = path.join(lib, 'Application Support'); fs.mkdirSync(as, { recursive: true });
      if (!fs.existsSync(path.join(lib, 'Keychains'))) fs.symlinkSync(path.join(home, 'Library', 'Keychains'), path.join(lib, 'Keychains'));
      if (!fs.existsSync(path.join(as, 'antigravity')) && fs.existsSync(path.join(home, 'Library', 'Application Support', 'antigravity'))) fs.symlinkSync(path.join(home, 'Library', 'Application Support', 'antigravity'), path.join(as, 'antigravity'));
      readable.push(path.join(home, 'Library', 'Keychains'), path.join(home, 'Library', 'Application Support', 'antigravity'));
      agyWrite = [agyHome, path.join(home, 'Library', 'Application Support', 'antigravity')];
    }
    const profile = seatbelt({ deny: agyDeny, write: [...new Set([...agyWrite, ...writeTmp])], cwd: real(cwd), ownDirs, local: true, gated: Boolean(gate), eyes, readable: [...new Set(readable)], hidden: gate ? [...new Set([home, real(home), '/Users', '/Volumes'])] : [], metadata: gate && agy ? [path.dirname(agy), home] : [] })
      // its shell is zsh too: the here-document files zsh keeps in /private/tmp, as claude's and codex's profiles allow them
      + `\n(allow file-read* file-write* ${ZSH_HEREDOC})`;
    return { cmd: 'sandbox-exec', env: { ...tmpEnv, ...(agyHome ? { HOME: agyHome } : {}), DO_NOT_TRACK: '1', ...(gate ? proxyEnv(gate.url) : {}), ...(toolbox?.env ?? {}) }, unset: [], profile, serial: true, gated: Boolean(gate), signIn,
      // its own terminal sandbox off (a user setting may turn it on): it is a seatbelt of its own, which cannot nest in this
      // harness's profile, and every command of its shell then fails with "sandbox-exec: ... Operation not permitted"
      // (0.6: up to 46 failed commands in one Gemini L4 session). This harness's profile holds its shell instead.
      args: ['-p', profile, 'agy', '--settings', JSON.stringify({ enableTerminalSandbox: false }), '-p', prompt + openFirstLine(images, cwd), '--model', author.id, '--dangerously-skip-permissions', '--output-format', 'stream-json'],
      probe: file => ({ cmd: 'sandbox-exec', args: ['-p', profile, '/bin/cat', file] }),
      closed: `the whole command runs under a seatbelt profile of this harness: neither its shell nor its file tools can read the repository, the subject list, the caches or other sessions, it writes only in its folder, its own settings folder and temporary folders, and ${gate ? 'reaches only this machine\'s loopback, where a gate passes its own service\'s hosts and refuses every other (no downloads, no installs)' : 'reaches the network on port 443 and this machine\'s loopback only'} (its own permission prompts are off inside the profile)${HELD}`, eyesHeld: Boolean(eyes) };
  }
  throw new Error(`author ${author.key}: a working session needs a shell, and "${author.cli}" is called without one here (claude, codex, agy and muse can)`);
}

/**
 * What the muse command reads and writes of the home folder `home` to sign in and run: {readable (its program: the
 * launcher and the program beside it, named muse*, with the launcher's notes .muse-*; its settings folder; the login
 * keychain), write (its settings and data folders), metadata (the folders above them, seen to exist, never listed),
 * signIn (where its sign-in lies), sessions (where it keeps each session's log), env (the launcher's update off)}.
 */
export function museFiles(home) {
  const muse = (() => { try { return execFileSync('/usr/bin/which', ['muse'], { encoding: 'utf8' }).trim(); } catch { return null; } })(), at = muse ? path.dirname(muse) : null;
  const program = at ? fs.readdirSync(at).filter(f => /^\.?muse/.test(f)).map(f => path.join(at, f)) : [];
  const settings = path.join(home, '.config', 'muse'), data = path.join(home, '.local', 'share', 'muse'), signIn = [settings, path.join(home, 'Library', 'Keychains')];
  return { readable: [...new Set([...program, ...signIn])], write: [settings, data], signIn, sessions: path.join(data, 'sessions'), env: { MUSE_NO_AUTO_UPDATE: '1' },
    metadata: [...new Set([...(at ? [at, path.dirname(at)] : []), path.join(home, '.config'), path.join(home, '.local'), path.join(home, '.local', 'share'), home, path.dirname(home)])] };
}

/** The folder Muse keeps a session's log in (its data folder: sessions/<year>/<month>/<day>/<session id>), or null while there is none. */
function museLog(root, id) {
  const find = (d, depth) => {
    let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return null; }
    for (const e of list) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (e.name === id) return path.join(d, e.name, 'session.jsonl');
      if (depth < 3) { const hit = find(path.join(d, e.name), depth + 1); if (hit) return hit; }
    }
    return null;
  };
  return find(root, 0);
}
/**
 * The file a session's transcript is read from (readTranscript): the command's own output `outFile`, or, for a
 * command that keeps its transcript in a log of its own (`call.log`, sessionCall: muse), that log; while the log is
 * not there yet, the output. `keep`: a file the log is copied to, so the run's folder holds what was read.
 */
export function transcriptFile(call, outFile, keep = null) {
  if (!call?.log) return outFile;
  call.log.file ??= museLog(call.log.root, call.log.id);
  if (!call.log.file || !fs.existsSync(call.log.file)) return outFile;
  if (keep) { fs.copyFileSync(call.log.file, keep); return keep; }
  return call.log.file;
}

/** The exposure the owner accepted for runs on his own machine (22 Nov): the model command signs in from the login keychain, and its shell runs under the same profile. */
export const SIGN_IN_EXPOSURE = 'a session\'s shell can read the model tool\'s own secret and list keychain entry names; accepted by the owner for runs on this machine';

const kindOfCommand = c => { const m = /(?:^|[\s;&|/])unpaint\s+(status|plan|look|cost|show|see|wait)\b/.exec(c); return m ? `unpaint ${m[1]}` : 'shell'; };

/** What a failed agy step says: its error is an object inside tool_info. */
const agyError = s => { const e = s.tool_info?.error ?? s.error ?? null; return e == null ? null : typeof e === 'string' ? e : e.message ?? JSON.stringify(e); };

/**
 * A session's transcript read: {text (its last message), tokens, tokensIn, tokensOut (null where the command does not
 * report them apart), costUSD (the command's own report, or null), calls: {kind: count}, commands: [shell
 * commands in order]}. claude: stream-json lines; codex: --json lines; agy: stream-json lines (a step_update for each
 * step as it starts and ends, the tool's parameters in it, and one result); muse: the lines of its own session log
 * (transcriptFile), read from logs of this machine (Muse Code 1.4.25): the tool calls of each model step with their
 * arguments, each call's result, each message, and a usage record for each request to its service.
 */
export function readTranscript(cli, out) {
  const calls = {}, commands = [], toolSteps = [], byId = new Map(); let text = '', tokens = null, costUSD = null, tokensIn = null, tokensOut = null, split = null;
  // the tokens split as the command reports them: fresh input, cached input, output (tokenSplit below)
  const add = (k, v) => { if (!Number.isFinite(v)) return; split ??= { freshIn: 0, cachedIn: 0, out: 0 }; split[k] = (split[k] ?? 0) + v; };
  const count = k => { calls[k] = (calls[k] ?? 0) + 1; };
  // each tool step for tool-use.mjs: its kind, the command or the place, and once it has ended its exit and the start of its output
  const kindOf = name => (/^(read_file|view_file|list_dir|find_by_name|grep_search|Read|Glob|Grep)$/.test(name) ? 'read' : /^(write_to_file|write_file|replace_file_content|multi_replace_file_content|sed_file|Write|Edit)$/.test(name) ? 'write' : name);
  const stepOf = (id, kind, t, tool = null) => { const st = { kind, text: String(t), exit: null, failed: false, output: null, ...(tool ? { tool } : {}) }; toolSteps.push(st); if (id != null) byId.set(id, st); return st; };
  const ended = (st, { exit = null, failed = false, output = null, pictures = null }) => { if (!st) return; if (pictures != null) st.pictures = pictures; const ex = exit ?? (/exited with code (\d+)/.exec(output ?? '')?.[1] != null ? Number(/exited with code (\d+)/.exec(output)[1]) : null); Object.assign(st, { exit: ex, failed: failed || (ex != null && ex !== 0), output: output == null ? null : String(output).slice(0, 2000) });
    // what the system refused, wherever in the output it was said (eyes-only.mjs reads these for a refused picture read)
    const denied = output == null ? [] : String(output).split('\n').filter(l => /operation not permitted|permission denied|EPERM|EACCES/i.test(l)).slice(0, 8).map(l => l.slice(0, 300)); if (denied.length) st.denied = denied; };
  const steps = new Set(), said = new Map(), costBy = new Map();
  for (const l of out.split('\n')) {
    let d; try { d = JSON.parse(l); } catch { continue; }
    if (cli === 'agy') {
      const s = d.step_update;
      if (d.event === 'step_update' && s?.step_type === 'tool' && !steps.has(s.step_index)) {
        // a tool step is counted once, when it is first seen (a step cut off by the clock never ends)
        steps.add(s.step_index); const name = s.tool_name ?? s.tool_info?.name ?? 'tool', par = s.tool_info?.parameters ?? {};
        if (name === 'run_command') { const c = String(par.CommandLine ?? ''); commands.push(c); count(kindOfCommand(c)); stepOf(s.step_index, 'shell', c); }
        else { count(/^(read_file|view_file|list_dir|find_by_name|grep_search)$/.test(name) ? 'read file' : /^(write_to_file|replace_file_content|multi_replace_file_content|sed_file)$/.test(name) ? 'write file' : name);
          const places = Object.entries(par).filter(([k, v]) => typeof v === 'string' && /path|file|dir|uri|cwd/i.test(k)).map(([, v]) => v); if (places.length) commands.push(`${name} ${places.join(' ')}`); stepOf(s.step_index, kindOf(name), places.join(' '), name); }
      }
      if (d.event === 'step_update' && s?.step_type === 'tool' && s.state && s.state !== 'ACTIVE') ended(byId.get(s.step_index), { failed: s.state !== 'DONE', output: s.tool_info?.output ?? agyError(s) ?? '' });   // a picture it opened has no words: '' says the step has ended
      if (d.event === 'step_update' && s?.step_type === 'agent_response') { if (s.text_delta) said.set(s.step_index, (said.get(s.step_index) ?? '') + s.text_delta); if (s.usage?.total_tokens) { tokens = (tokens ?? 0) + s.usage.total_tokens; add('freshIn', s.usage.input_tokens); add('cachedIn', s.usage.cache_read_tokens); add('out', s.usage.output_tokens); add('thinking', s.usage.thinking_tokens); } }
      if (d.event === 'result' && d.result?.response) text = String(d.result.response);
      continue;
    }
    if (cli === 'muse') {
      const e = d.payload?.event ?? {};
      if (e.kind === 'assistant_tool_calls_committed') for (const c of e.tool_calls ?? []) {
        let par = {}; try { par = JSON.parse(c.args ?? '{}') ?? {}; } catch { /* arguments that are not JSON: the step is counted without them */ }
        if (c.name === 'bash') { const line = String(par.command ?? ''); commands.push(line); count(kindOfCommand(line)); stepOf(c.call_id, 'shell', line); }
        else { count(kindOf(c.name) === 'read' ? 'read file' : kindOf(c.name) === 'write' ? 'write file' : c.name); const f = par.path ?? par.file_path; if (f) commands.push(`${c.name} ${f}`); stepOf(c.call_id, kindOf(c.name), f ?? '', c.name); }
      }
      // a shell result is JSON text with its exit code in it
      if (e.kind === 'tool_result_batch_committed') for (const r of e.results ?? []) { const ex = /"exit_code":\s*(-?\d+)/.exec(r.text ?? '')?.[1]; ended(byId.get(r.tool_call_id), { exit: ex == null ? null : Number(ex), output: r.text ?? null }); }
      if (e.kind === 'assistant_message_committed' && e.text?.trim()) text = e.text;
      // one record for each request to its service (the main model's and a subagent's alike); a tool's own record is not tokens
      const u = e.kind === 'goal_usage_attribution' && e.record?.usage_family === 'provider' ? e.record.quantity : null;
      if (u) { add('freshIn', (u.input_tokens || 0) - (u.cached_tokens || 0)); add('cachedIn', u.cached_tokens || 0); add('out', u.output_tokens || 0); add('thinking', u.reasoning_tokens || 0); tokensIn = (tokensIn ?? 0) + (u.input_tokens || 0); tokensOut = (tokensOut ?? 0) + (u.output_tokens || 0); tokens = tokensIn + tokensOut; }
      continue;
    }
    if (cli === 'claude' || cli === 'mlx') {
      if (d.type === 'assistant') for (const b of d.message?.content ?? []) {
        if (b.type === 'text' && b.text?.trim()) text = b.text;
        if (b.type !== 'tool_use') continue;
        if (b.name === 'Bash') { const c = String(b.input?.command ?? ''); commands.push(c); count(kindOfCommand(c)); stepOf(b.id, 'shell', c); }
        else { count(b.name === 'Read' ? 'read file' : ['Write', 'Edit'].includes(b.name) ? 'write file' : b.name); const f = b.input?.file_path ?? b.input?.path; if (f) commands.push(`${b.name} ${f}`); stepOf(b.id, kindOf(b.name), f ?? '', b.name); }
      }
      if (d.type === 'user') for (const b of d.message?.content ?? []) if (b.type === 'tool_result') ended(byId.get(b.tool_use_id), { failed: Boolean(b.is_error), output: typeof b.content === 'string' ? b.content : (b.content ?? []).map(x => x.text ?? '').join('\n') , pictures: Array.isArray(b.content) ? b.content.filter(x => x.type === 'image').length : 0 });
      if (d.type === 'result') { const u = d.usage ?? {}; if (d.result) text = String(d.result); const tin = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((a, k) => a + (u[k] || 0), 0); add('freshIn', (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0)); add('cacheWriteIn', u.cache_creation_input_tokens || 0); add('cachedIn', u.cache_read_input_tokens || 0); add('out', u.output_tokens || 0);
        tokensIn = (tokensIn ?? 0) + tin; tokensOut = (tokensOut ?? 0) + (u.output_tokens || 0); tokens = (tokens ?? 0) + tin + (u.output_tokens || 0);
        // total_cost_usd is the session's cost so far, said again each time the session ends (a background task wakes it and it
        // ends once more): a session's cost is its last report, not the sum of them (its usage, above, is each ending's own).
        // A report lower than the one before it under the same session id is a counter begun again: the earlier one is kept.
        if (cli === 'mlx') costUSD = 0; else if (d.total_cost_usd != null) { const k = d.session_id ?? '', c = costBy.get(k) ?? { before: 0, now: 0 }; if (d.total_cost_usd < c.now) c.before += c.now; c.now = d.total_cost_usd; costBy.set(k, c); costUSD = [...costBy.values()].reduce((a, x) => a + x.before + x.now, 0); } }
    } else {
      if (d.type === 'item.completed' && d.item) {
        const it = d.item;
        if (it.type === 'agent_message' && it.text) text = it.text;
        else if (it.type === 'command_execution') { const c = String(it.command ?? ''); commands.push(c); count(kindOfCommand(c)); ended(stepOf(null, 'shell', c), { exit: it.exit_code ?? null, output: it.aggregated_output ?? null }); }
        else if (it.type === 'file_change') count('write file');
        else if (it.type !== 'reasoning' && it.type !== 'agent_message') count(it.type);
      }
      if (d.type === 'turn.completed' && d.usage) { add('freshIn', (d.usage.input_tokens || 0) - (d.usage.cached_input_tokens || 0)); add('cachedIn', d.usage.cached_input_tokens || 0); add('out', d.usage.output_tokens || 0); tokensIn = (tokensIn ?? 0) + (d.usage.input_tokens || 0); tokensOut = (tokensOut ?? 0) + (d.usage.output_tokens || 0); tokens = tokensIn + tokensOut; }
    }
  }
  if (cli === 'agy' && !text && said.size) text = [...said].sort((a, b) => a[0] - b[0]).at(-1)[1];
  return { text, tokens: tokens || null, tokensIn: tokensIn || null, tokensOut: tokensOut || null, tokenSplit: tokenSplit(cli, split), costUSD, calls, commands, steps: toolSteps };
}

/**
 * Commands (shell, and file tools with their path) that name a place the session must not reach, the painter itself,
 * or another session's folder. `own`: the session's own folder, which it may name freely; so may it the folder its
 * command keeps its own long tool results in, which is named for the session's folder with every mark turned to "-".
 */
export function reachedOutside(commands, roots, own = []) {
  // its own folder's name (unpaint-session-<author>-<6 random>) is its own under any parent, a mistyped one included:
  // no other session has that name; the places it must not reach (roots) are still checked in full
  const names = own.filter(Boolean).flatMap(o => [o, o.replace(/[^A-Za-z0-9]/g, '-')]).sort((a, b) => b.length - a.length);
  const bases = [...new Set(own.filter(Boolean).map(o => path.basename(o)).filter(b => /^unpaint-session-/.test(b)))].map(b => new RegExp(`${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'g'));
  const mine = c => bases.reduce((t, b) => t.replace(b, '.'), names.reduce((t, o) => t.replaceAll(o, '.'), c));
  return commands.filter(c => { const t = mine(c); return roots.some(r => r && t.includes(r)) || /paint-plate|value-plan-preview|unpaint-session-/.test(t); }).map(c => c.slice(0, 300));
}

/** The folder a kept session worked in, read back from its commands (the path of a session folder they name most). */
export function ownFolderOf(commands) {
  const seen = new Map();
  for (const c of commands) for (const m of c.matchAll(/\/[^\s'"`]*?\/unpaint-session-[a-z0-9]+(?:-[a-z0-9]+)*-[A-Za-z0-9]{6}(?![A-Za-z0-9])/g)) seen.set(m[0], (seen.get(m[0]) ?? 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Pictures in the session's folder that the harness did not put there (a plan drawn by other means would be one). */
const HARNESS_PICTURES = new Set(['mine/drawing.png', 'mine/forms.png', 'mine/forms-ids.png']);
export function ownPictures(dir) {
  const out = [], walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name), rel = path.relative(dir, f); if (e.isDirectory()) { if (!['inputs', 'auto', 'looks', 'sees', 'drawing', 'previous', 'auto-painting', 'auto-result', '.requests'].includes(rel)) walk(f); } else if (/\.(png|jpe?g|gif|webp|bmp|tiff?|svg|ppm|pgm|pdf|html?)$/i.test(e.name) && !HARNESS_PICTURES.has(rel)) out.push(rel); } };
  walk(dir); return out.sort();
}

/**
 * Run the session's command until it ends or `over()` says the benchmark's budget and the minutes to hand in are used; then it and every process it started
 * are ended (SIGTERM, and SIGKILL to the group after `graceMs`). Its output goes to outFile/errFile.
 * Resolves {exit, ended: 'done' | 'budget reached' | 'not started', error}. `stop()`: a reason to end the session now
 * (a string, which becomes `ended`), or null.
 */
export function runSession(call, { cwd, outFile, errFile, over, stop = () => null, env = cleanEnv(), everyMs = 5000, graceMs = 10000 }) {
  return new Promise(resolve => {
    const mine = { ...env, ...call.env }; for (const k of call.unset ?? []) delete mine[k];
    let closed = false; const out = fs.openSync(outFile, 'w'), err = fs.openSync(errFile, 'w'), close = () => { if (closed) return; closed = true; fs.closeSync(out); fs.closeSync(err); };
    let child, cut = null, killer = null;
    try { child = spawn(call.cmd, call.args, { cwd, env: mine, stdio: [call.stdin != null ? 'pipe' : 'ignore', out, err], detached: true }); if (call.stdin != null) { child.stdin.on('error', () => {}); child.stdin.end(call.stdin); } } catch (e) { close(); resolve({ exit: null, ended: 'not started', error: e.message }); return; }
    const group = sig => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
    const timer = setInterval(() => { let why = null; if (!cut) { try { why = stop(); } catch { /* read again when the session ends */ } why ??= over() ? 'budget reached' : null; } if (why) { cut = why; group('SIGTERM'); killer = setTimeout(() => group('SIGKILL'), graceMs); } }, everyMs);
    child.on('error', e => { clearInterval(timer); close(); resolve({ exit: null, ended: 'not started', error: `${e.code === 'ENOENT' ? `\`${call.cmd}\` is not installed or not on PATH` : e.message} (needs ${needsOf(call.cmd)})` }); });
    child.on('close', code => { clearInterval(timer); if (killer) clearTimeout(killer); group('SIGKILL'); close(); resolve({ exit: code, ended: cut ?? 'done', error: !cut && code !== 0 ? `the model's command ended with exit ${code}` : null }); });
  });
}
