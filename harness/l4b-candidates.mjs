// Every script an L4b session compiled within its budget, kept in the run folder: candidates/NNN/ holds the script as
// compiled, the script as written when it differs, the choice with its lines and forms files, and proof.png when a
// whole-sheet look of exactly that choice was painted. A seeded session's seed is candidate 0 (folder 000), with the
// proof it came with. candidates/index.json lists them in the order they first compiled, with stroke counts, each
// proof's score against the original and which one was painted as the final (cli.mjs chooses the best-scoring;
// --from DIR --candidate N paints another). It is rewritten after each change, so a session that is cut off leaves
// it whole.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export const CANDIDATES_FORMAT = 'l4b-candidates 2';
const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const pretty = obj => JSON.stringify(obj, null, 1) + '\n';

/** What makes two compiled choices the same candidate: the checked script and the tools and settings laid over it. */
export function candidateKey(choice, script) {
  const t = choice?.tools ?? null;
  return sha(JSON.stringify([script, choice?.sets ?? [], t ? { medium: t.medium ?? null, ink: t.ink ?? null, drawingStyle: t.drawingStyle ?? null, startDropped: Boolean(t.startDropped), linesEdit: t.linesEdit ?? null, formsEdit: t.formsEdit ?? null, perForm: t.perFormGiven ?? null } : null])).slice(0, 16);
}

/** The choice as a session folder would hold it, naming the files written beside it. */
function choiceFile(choice) {
  const t = choice.tools ?? {};
  let lines = t.linesEdit ?? null;
  if (lines && t.startDropped) lines = { ...lines, rules: [{ where: {}, do: 'drop' }, ...(lines.rules ?? [])] };
  return {
    lines, forms: t.formsEdit ?? null,
    choice: {
      kind: choice.kind, script: 'script.json',
      ...(choice.sets?.length ? { settings: Object.fromEntries(choice.sets) } : {}),
      ...(lines ? { lines: 'my-lines.json' } : {}), ...(t.formsEdit ? { forms: 'my-forms.json' } : {}),
      ...(t.perFormGiven ? { perForm: t.perFormGiven } : {}),
      ...(t.medium ? { medium: t.medium } : {}), ...(t.ink ? { ink: t.ink } : {}), ...(t.drawingStyle ? { drawingStyle: t.drawingStyle } : {}),
      ...(choice.why ? { why: choice.why } : {}),
    },
  };
}

/**
 * The keeper of one session's candidates in `dir` (the run's author/candidates). `budget` is the session's L4b budget,
 * written into the index. add() and proof() never throw into the session: a fault is recorded in the index.
 */
export function candidateKeeper(dir, { budget = null } = {}) {
  const list = [], faults = [], held = new Map();   // held: index -> {choice, script, raw} as compiled, for painting the chosen one
  const write = () => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, 'index.json.tmp');
    fs.writeFileSync(tmp, pretty({
      format: CANDIDATES_FORMAT,
      note: 'Every script this L4b session compiled within its budget, in the order each first compiled; candidate 0, when there is one, is the seed the session started from. "final" marks the one that was painted as the final: the best-scoring candidate with a whole-sheet proof ("score": lower is closer to the original; l4b-score.mjs), else what the session handed in. Each folder holds script.json (as compiled: shape numbers already in millimetres), raw-script.json (as written, when it differs), choice.json with its lines and forms files, and proof.png (the dried whole-sheet look of exactly this choice, when one was painted).',
      budget, final: list.find(c => c.final)?.index ?? null, candidates: list.map(({ key, ...c }) => ({ ...c, key })), ...(faults.length ? { faults } : {}),
    }));
    fs.renameSync(tmp, path.join(dir, 'index.json'));
  };
  const put = ({ index, choice, script, raw, plan, strokes, washes, split }) => {
    const folder = String(index).padStart(3, '0'), at = path.join(dir, folder), text = pretty(script), f = choiceFile(choice);
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'script.json'), text);
    if (raw && JSON.stringify(raw) !== JSON.stringify(script)) fs.writeFileSync(path.join(at, 'raw-script.json'), pretty(raw));
    fs.writeFileSync(path.join(at, 'choice.json'), pretty(f.choice));
    if (f.lines) fs.writeFileSync(path.join(at, 'my-lines.json'), pretty(f.lines));
    if (f.forms) fs.writeFileSync(path.join(at, 'my-forms.json'), pretty(f.forms));
    const entry = { index, folder, key: candidateKey(choice, script), plans: plan == null ? [] : [plan], compiledAt: new Date().toISOString(), passages: script.passages?.length ?? null, washes, strokes,
      split, gzipBytes: gzipSync(Buffer.from(JSON.stringify(raw ?? script))).length, scriptSha256: sha(text), proof: null, score: null, final: false };
    list.push(entry); held.set(index, { choice, script, raw });
    return entry;
  };
  const guarded = (what, fn) => { try { return fn(); } catch (e) { faults.push(`${what}: ${String(e.message).slice(0, 200)}`); try { write(); } catch { /* the folder cannot be written */ } return null; } };
  return {
    /**
     * The seed a session starts from: candidate 0, with the proof it came with. `strokes`, `split` its compiled
     * strokes (the seed's record); `proof` {sheet (PNG buffer), cells, marks (its missing-forms count)}.
     */
    seed: ({ choice, script, raw = null, strokes = null, split = null, proof }) => guarded('seed', () => {
      if (list.length) throw new Error('the seed is kept before any other candidate');
      const entry = put({ index: 0, choice, script, raw, plan: null, strokes, washes: null, split });
      entry.seed = true;
      fs.writeFileSync(path.join(dir, entry.folder, 'proof.png'), proof.sheet);
      entry.proof = { file: `${entry.folder}/proof.png`, look: 0, cells: proof.cells ?? null, fullCells: proof.cells ?? null, seconds: null, marks: proof.marks ?? null };
      write();
      return entry;
    }),
    /** A choice that compiled within the budget: kept once. `result` capPlan()'s ({summary, strokeSplit}); `plan` the session's plan number; `raw` the script as written. */
    add: ({ choice, script, raw = null, result, plan = null }) => guarded('add', () => {
      if (!script || !result?.ok) return null;
      const key = candidateKey(choice, script), had = list.find(c => c.key === key);
      if (had) { if (plan != null && !had.plans.includes(plan)) { had.plans.push(plan); write(); } return had; }
      const s = result.summary ?? {}, entry = put({ index: list.some(c => c.index === 0) ? list.length : list.length + 1, choice, script, raw, plan, strokes: s.strokes ?? null, washes: s.washes ?? null, split: result.strokeSplit ?? null });
      write();
      return entry;
    }),
    /** A whole-sheet look of a kept choice, painted and dried: its sheet becomes the candidate's proof (the latest look wins). */
    proof: ({ choice, script, look = null, sheet, painted = null, marks = null }) => guarded('proof', () => {
      const c = script && sheet ? list.find(x => x.key === candidateKey(choice, script)) : null;
      if (!c) return null;
      fs.writeFileSync(path.join(dir, c.folder, 'proof.png'), sheet);
      c.proof = { file: `${c.folder}/proof.png`, look, cells: painted?.cells ?? null, fullCells: painted?.fullCells ?? null, seconds: painted?.seconds ?? null, marks };
      c.score = null;
      write();
      return c;
    }),
    /** A candidate's proof scored against the original (l4b-score.mjs proofScore). */
    score: (index, score) => guarded('score', () => { const c = list.find(x => x.index === index); if (!c) return null; c.score = score; write(); return c; }),
    /** The index of the candidate this choice and script are, or null. */
    indexOf: (choice, script) => (script ? list.find(c => c.key === candidateKey(choice, script))?.index ?? null : null),
    /** A candidate as compiled: {choice, script, raw}, to paint it. Null for an index not kept. */
    held: index => held.get(index) ?? null,
    /** The session has ended: the choice that is painted as the final is marked. Returns the record for run.json. */
    finish: ({ choice = null, script = null } = {}) => guarded('finish', () => {
      const key = script ? candidateKey(choice, script) : null;
      for (const c of list) c.final = key != null && c.key === key;
      write();
      return { format: CANDIDATES_FORMAT, index: path.join(dir, 'index.json'), kept: list.length, proofs: list.filter(c => c.proof).length, final: list.find(c => c.final)?.index ?? null, ...(faults.length ? { faults } : {}) };
    }) ?? { format: CANDIDATES_FORMAT, index: path.join(dir, 'index.json'), kept: list.length, faults },
    list: () => list.map(c => ({ ...c })),
  };
}
