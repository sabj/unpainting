// Every script an L4b session compiled within its budget, kept in the run folder so a reviewer can pick the final
// later (cli.mjs): candidates/NNN/ holds the script as compiled, the script as written when it differs, the choice
// with its lines and forms files, and proof.png when a whole-sheet look of exactly that choice was painted.
// candidates/index.json lists them in the order they first compiled, with stroke counts. It is rewritten after each
// change, so a session that is cut off leaves it whole.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export const CANDIDATES_FORMAT = 'l4b-candidates 1';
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
  const list = [], faults = [];
  const write = () => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, 'index.json.tmp');
    fs.writeFileSync(tmp, pretty({
      format: CANDIDATES_FORMAT,
      note: 'Every script this L4b session compiled within its budget, in the order each first compiled. "final" marks the one that was painted as the final: the last compiled choice. Each folder holds script.json (as compiled: shape numbers already in millimetres), raw-script.json (as written, when it differs), choice.json with its lines and forms files, and proof.png (the dried whole-sheet look of exactly this choice, when one was painted).',
      budget, final: list.find(c => c.final)?.index ?? null, candidates: list.map(({ key, ...c }) => ({ ...c, key })), ...(faults.length ? { faults } : {}),
    }));
    fs.renameSync(tmp, path.join(dir, 'index.json'));
  };
  const guarded = (what, fn) => { try { return fn(); } catch (e) { faults.push(`${what}: ${String(e.message).slice(0, 200)}`); try { write(); } catch { /* the folder cannot be written */ } return null; } };
  return {
    /** A choice that compiled within the budget: kept once. `result` capPlan()'s ({summary, strokeSplit}); `plan` the session's plan number; `raw` the script as written. */
    add: ({ choice, script, raw = null, result, plan = null }) => guarded('add', () => {
      if (!script || !result?.ok) return null;
      const key = candidateKey(choice, script), had = list.find(c => c.key === key);
      if (had) { if (plan != null && !had.plans.includes(plan)) { had.plans.push(plan); write(); } return had; }
      const index = list.length + 1, folder = String(index).padStart(3, '0'), at = path.join(dir, folder), text = pretty(script), f = choiceFile(choice);
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'script.json'), text);
      if (raw && JSON.stringify(raw) !== JSON.stringify(script)) fs.writeFileSync(path.join(at, 'raw-script.json'), pretty(raw));
      fs.writeFileSync(path.join(at, 'choice.json'), pretty(f.choice));
      if (f.lines) fs.writeFileSync(path.join(at, 'my-lines.json'), pretty(f.lines));
      if (f.forms) fs.writeFileSync(path.join(at, 'my-forms.json'), pretty(f.forms));
      const s = result.summary ?? {};
      const entry = { index, folder, key, plans: plan == null ? [] : [plan], compiledAt: new Date().toISOString(), passages: script.passages?.length ?? null, washes: s.washes ?? null, strokes: s.strokes ?? null,
        split: result.strokeSplit ?? null, gzipBytes: gzipSync(Buffer.from(JSON.stringify(raw ?? script))).length, scriptSha256: sha(text), proof: null, final: false };
      list.push(entry); write();
      return entry;
    }),
    /** A whole-sheet look of a kept choice, painted and dried: its sheet becomes the candidate's proof (the latest look wins). */
    proof: ({ choice, script, look = null, sheet, painted = null }) => guarded('proof', () => {
      const c = script && sheet ? list.find(x => x.key === candidateKey(choice, script)) : null;
      if (!c) return null;
      fs.writeFileSync(path.join(dir, c.folder, 'proof.png'), sheet);
      c.proof = { file: `${c.folder}/proof.png`, look, cells: painted?.cells ?? null, fullCells: painted?.fullCells ?? null, seconds: painted?.seconds ?? null };
      write();
      return c;
    }),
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
