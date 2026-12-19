// The command line of `npm run paint`:
//   npm run paint -- <subject[,subject...]> plan|paint|prepare|look|preflight [--author auto|<model key>[,...]] [--studies locked|author]
//                    [--work session|rounds|reply] [--level L1|L2|L3|L4|L4-retry] [--retries N] [--try N] [--previous <dir>]
//                    [--looks N] [--wallminutes N] [--graceminutes N] [--steps N] [--reverts N] [--from <dir>] [--lines FILE.json|standard]
//                    [--set key=value ...] [--jobs N] [--out <dir>] [--dry-run] [--open]
// Nothing here touches a file: it turns the words into one request object, or throws with the usage.

export const USAGE = `usage: npm run paint -- <subject[,subject...]> plan|paint|prepare|look|preflight [options]

  plan                  the wash plan only, on the CPU (minutes)
  paint                 the whole painting, on the GPU
  look                  one look of a kept choice (--author choice:<folder>), painted for real, small, as a
                        session's look is: with --until N stopped after stage N, with --region x0,y0,x1,y1 (mm)
                        a script's passages in that box only. No model is called. Writes its cost in units
  preflight             a two-minute check of each --author model through the session harness, before a real
                        session: it opens a picture and says what it shows, runs ./unpaint plan once and writes a
                        file. Nothing is painted. Prints a table and writes preflight.json
  prepare               make the subject's prepared inputs for this code, once, before any session: the code
                        planner's plan and the studies' traced shapes and one look of it, the same
                        for every level. A session finds them in seconds and does not start without them
  --author a[,b...]     who writes the wash plan: auto (the code planner, the control), a model key of
                        harness/authors.json or bench/models.json, or script:FILE.json (a kept script).
                        Several authors make a grid, subjects down and authors across. Default auto.
  --work rounds         Fixed conversation for L1 to L3. The model writes a script, sees its own dried sheet after
                        each look, and can edit the script before hand-in.
  --work session|reply  session (default) opens a shell for L4. reply takes one read-only answer.
  --level L1|L2|L3|L4   Each level starts fresh. The default level is L2.
                        L1: source picture, script format and painting tips.
                        L2: adds three colour studies. L1 and L2 start on blank paper and allow freehand lines.
                        L3: adds an opt-in drawing, named forms, traced shapes, and Auto's plan and painting.
                        L4: L3's inputs in an isolated shell with ./unpaint tools.
                        L4-retry replays the November 23–24 runs with --previous.
  --retries N           retries at the replay level L4-retry (default 1), and --try N which of them this is (default 1)
  --previous <dir>      the run folder of the result this retry starts from (its finished full-size painting)
  --looks U             the benchmark's budget for looks in one try, in units (default 3). A look has a fixed price:
                        0.3 for the whole sheet at half size, 1.0 at full size, its share when stopped at a stage
                        or cut to a region, never under 0.05. How it paints (sweeps, water, dryings) and machine
                        seconds are recorded, never charged
  --wallminutes N       Author clock (benchmark: 60 minutes). Harness and painter waits are tracked separately.
                        A separate elapsed-time limit applies.
  --graceminutes N      minutes a session has to hand in after the safety stop (default 10)
  --steps N             the benchmark's budget of the model's own steps: its tool calls (default 1000). When the
                        rendering units or the steps are used the session is asked to hand in what it has and the
                        run says so; it is not a failure. The full-size final is painted after the session
  --reverts N           how often a session may go back to a choice it had left (default 20); every return is
                        counted and reported, and past this number a return is refused
  --from <dir>          paint what the sessions of an earlier run handed over (its --out folder), calling no model:
                        plan first, look, then paint the same choices.
  --candidate N         with --from: paint candidate N of that L4b session (author/candidates/index.json) as the
                        final, in place of the one the session painted (0 is a seeded session's seed)
  --lines FILE.json|standard
                        the drawing of a kept script or plan edit (--author script:FILE, edit:FILE) that lies in
                        no session's folder: a choice of lines as a session writes it, or the word standard for
                        the registered drawing, whole. Such a file is refused without it: the drawing is never
                        chosen for it unasked. A file in its session's folder takes that session's lines.
  --studies locked|author
                        locked: the author gets the registered studies as they are (default).
                        author: the author first briefs its own studies; the local image model makes them
                        (with --work reply only: a session cannot make studies yet).
  --set key=value       one setting for this run, repeatable. drawing=<stem>, width=<cells>, sheetmm=<mm>,
                        masks=<receipt.json>|none, floors=6,4,2, study2.clusters=20 (a
                        wash-plan setting of the second study), heapmb=<MB>; any other key is a paint-plate option.
  --jobs N              GPU paintings at once (default 2; 6 on an otherwise idle M5 Max: docs/running.md). Paintings
                        started elsewhere count: the number is for the whole machine, and commands waiting
                        together start one at a time, the longest-waiting first (machine-gate.mjs). A failed
                        painting is recorded in its cell while the rest go on. A running queue takes a new
                        number written into <out>/jobs.
  --out <dir>           where the run is written (default work/paint/<time>-<subjects>-<mode>)
  --dry-run             print what would run and stop
  --open                open the finished sheet in Preview (nothing is opened without it; --no-open is still
                        accepted and means the same as leaving --open out)

A subject may name a variant kept in harness/variants.json: h36:approved.
"all" is every registered subject not already named: all, or a,b,all to paint a and b first.`;

const VALUED = new Set(['--author', '--studies', '--set', '--out', '--jobs', '--work', '--looks', '--wallminutes', '--graceminutes', '--steps', '--reverts', '--level', '--try', '--retries', '--until', '--region', '--previous', '--from', '--candidate', '--lines']);
const FLAGS = new Set(['--dry-run', '--open', '--no-open']);

/**
 * {subjects: [{id, variant}], mode, prepare, authors, studies, work, level, tryNumber, previous, looks,
 * wallMinutes, graceMinutes, steps, reverts, retries, look, until, region, from, sets: [[key, value]], jobs, out, dryRun, open}. `prepare`: the word was
 * prepare; `mode` is then plan (the plan alone) or paint (level 4: the painting too). Throws on anything unknown.
 */
export function parseArgs(argv) {
  const words = [], given = { '--set': [] }, flags = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) { flags.add(a); continue; }
    if (VALUED.has(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      if (a === '--set') given[a].push(v); else if (a in given) throw new Error(`${a} is given twice`); else given[a] = v;
      continue;
    }
    if (a === '--critique') throw new Error('--critique is gone: no critique, score or verdict is handed to a model at any level; before a retry it judges its own previous painting');
    if (a === '--minutes') throw new Error('--minutes is gone: use --wallminutes to set the author time budget (default 60)');
    if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    words.push(a);
  }
  if (words.length !== 2) throw new Error('give the subject(s) and plan, paint or prepare');
  const [names, word] = words;
  if (!['plan', 'paint', 'prepare', 'look', 'preflight'].includes(word)) throw new Error(`the second word is plan, paint, prepare, look or preflight, not "${word}"`);
  const level = given['--level'] ?? 'L2';
  if (!['L1', 'L2', 'L3', 'L4', 'L4b', 'L4-retry'].includes(level)) throw new Error('--level is L1, L2 or L3 (fixed rounds), L4 (an open session), L4b (open-book optimization), or L4-retry (the old level 4, to replay runs of 23-24 Nov only)');
  // preparing at L3, L4 or L4b paints Auto's full-size painting too: those levels hand it over
  const prepare = word === 'prepare', look = word === 'look', preflight = word === 'preflight', mode = prepare ? (['L3', 'L4', 'L4b'].includes(level) ? 'paint' : 'plan') : look || preflight ? 'plan' : word;
  const subjects = list(names).map(s => { const [id, variant = null, more] = s.split(':'); if (!id || more !== undefined) throw new Error(`subject "${s}": write name or name:variant`); return { id, variant }; });
  const authors = list(given['--author'] ?? 'auto');
  if (prepare && (authors.length !== 1 || authors[0] !== 'auto')) throw new Error('prepare makes the automatic plan (and painting): it takes no --author');
  if (look && (authors.length !== 1 || !authors[0].startsWith('choice:'))) throw new Error('look paints one look of a kept choice, small, as a session\'s look is painted: give --author choice:<folder holding choice.json>');
  if (!look && (given['--until'] !== undefined || given['--region'] !== undefined)) throw new Error('--until and --region belong to the word look');
  if (prepare) for (const f of ['--from', '--previous', '--try', '--out']) if (given[f] !== undefined) throw new Error(`prepare takes no ${f}`);
  for (const [what, l] of [['subject', subjects.map(s => `${s.id}:${s.variant}`)], ['author', authors]]) {
    if (!l.length) throw new Error(`no ${what} named`);
    if (new Set(l).size !== l.length) throw new Error(`a ${what} is named twice`);
  }
  const studies = given['--studies'] ?? 'locked';
  if (!['locked', 'author'].includes(studies)) throw new Error('--studies is locked or author');
  if (studies === 'author' && authors.every(a => a === 'auto')) throw new Error('--studies author needs a model as --author (the code planner makes no studies)');
  const work = given['--work'] ?? 'session';
  if (!['session', 'reply', 'rounds'].includes(work)) throw new Error('--work is session, rounds or reply');
  if (level === 'L1' && (work !== 'rounds' || prepare)) throw new Error('--level L1 is run here as fixed rounds (--work rounds): the subject, the toolkit and the tips, no prepared inputs. Level 1 with its own kit and a shell is bench/scripts/run.mjs --round V3');
  if (studies === 'author' && work === 'session') throw new Error('--studies author needs --work reply: a working session cannot make its own studies yet');
  const whole = (flag, least, most) => { if (given[flag] === undefined) return null; const n = Number(given[flag]); if (!(Number.isInteger(n) && n >= least && n <= most)) throw new Error(`${flag}: a whole number, ${least} to ${most}`); return n; };
  const looks = given['--looks'] === undefined ? null : Number(given['--looks']);
  if (looks !== null && !(looks > 0 && looks <= 100000)) throw new Error('--looks: the rendering budget of a try in units, a number above 0 (a full look costs 1)');
  const retries = whole('--retries', 1, 1000) ?? 1, until = whole('--until', 1, 9);
  const wallMinutes = whole('--wallminutes', 1, 100000), graceMinutes = whole('--graceminutes', 0, 600), steps = whole('--steps', 1, 1000000), reverts = whole('--reverts', 0, 100000), tryNumber = whole('--try', 1, 100000) ?? 1;
  const sets = given['--set'].map(s => {
    const at = s.indexOf('=');
    if (at < 1 || at === s.length - 1) throw new Error(`--set ${s}: write key=value`);
    return [s.slice(0, at), s.slice(at + 1)];
  });
  const keys = sets.map(([k]) => k);
  if (new Set(keys).size !== keys.length) throw new Error('a --set key is given twice');
  const jobs = given['--jobs'] === undefined ? null : Number(given['--jobs']);
  const candidate = given['--candidate'] === undefined ? null : Number(given['--candidate']);
  if (candidate !== null && !(Number.isInteger(candidate) && candidate >= 0)) throw new Error('--candidate: the number of a kept L4b candidate (0 is a seeded session\'s seed)');
  if (candidate !== null && !given['--from']) throw new Error('--candidate goes with --from <dir>: it paints candidate N of that L4b session as the final');
  if (jobs !== null && !(Number.isInteger(jobs) && jobs >= 1 && jobs <= 16)) throw new Error('--jobs: a whole number of paintings at once, 1 to 16');
  if (preflight && (authors.includes('auto') || authors.some(a => a.includes(':')))) throw new Error('preflight checks models through the session harness: give --author <model key>[,<model key>...]');
  return { subjects, mode, prepare, preflight, look, until, region: given['--region'] ?? null, authors, studies, work, level, tryNumber, retries, previous: given['--previous'] ?? null, looks, wallMinutes, graceMinutes, steps, reverts, from: given['--from'] ?? null, candidate, lines: given['--lines'] ?? null, sets, jobs, out: given['--out'] ?? null, dryRun: flags.has('--dry-run'), open: flags.has('--open') && !flags.has('--no-open') };
}

function list(s) { return s.split(',').map(x => x.trim()).filter(Boolean); }
