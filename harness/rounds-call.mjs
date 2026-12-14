// The model's side of fixed rounds (rounds.mjs): each round is one call of the provider's own command in its
// single-prompt print mode, with no shell and no tools, the pictures attached, plain text back. The conversation of
// one level is continued with the command's own resume flag, which is what keeps the provider's prompt cache; when a
// continued call fails, the round is asked once more as a fresh call that carries the transcript so far, and the
// round's record says so (never silently).
//   claude  -p, the message (text and pictures) on stdin as stream-json, --tools "" (no tool at all), --resume ID
//   codex   exec --json -s read-only -i PICTURE (its shell cannot be removed, only made read-only: it works in a
//           folder that holds the pictures and nothing else), exec resume THREAD
//   agy     -p --mode plan --sandbox, the pictures named by path for its one allowed tool (read_file), --conversation ID
//   muse    exec --image PICTURE --disable-shell --disable-write --disable-web-tools, no workspace, the same --session-id
// A stand-in ("dry": dryModel below) answers from a script, for tests and a dry run: no model is called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { readTranscript, cleanEnv, museFiles, transcriptFile, seatbelt, userCacheDir } from './session.mjs';
import { museUsage } from '../bench/scripts/runners.mjs';
import { ownTemp, release as releaseTemp } from './own-temp.mjs';

/** Minutes a model may take over one round's reply. */
export const ROUND_MINUTES = 40;
/** The commands rounds can call, and what each needs. */
export const ROUNDS_CLIS = Object.freeze({
  claude: 'the `claude` command, logged in',
  codex: 'the `codex` command, logged in',
  agy: 'the `agy` command, logged in',
  muse: 'the `muse` command, logged in',
  mlx: 'local rapid-mlx server (RAPID_MLX_URL, default http://127.0.0.1:7659) via `claude`',
  dry: 'nothing: a scripted stand-in',
});

export const ROUNDS_AT_ONCE = Object.freeze({ claude: 6, codex: 6, agy: 3, muse: 3, mlx: 1, dry: 12 });

const mediaOf = f => (/\.jpe?g$/i.test(f) ? 'image/jpeg' : /\.webp$/i.test(f) ? 'image/webp' : 'image/png');

/**
 * The command of one round. `state` {id: the conversation's id once known, uuid: one made for this level}; `resume`:
 * continue the conversation. {cmd, args, env, stdin, parse(stdout) -> {text, tokens, costUSD, id}}.
 */
export function roundCall(author, { text, images, cwd, state, resume }) {
  const split = (cli, out) => { const t = readTranscript(cli, out), s = t.tokenSplit?.reported ? t.tokenSplit : null; return { text: t.text, costUSD: t.costUSD, tokens: s ? { fresh: s.freshIn ?? 0, cached: s.cachedIn ?? 0, output: s.out ?? 0, ...(s.cacheWriteIn != null ? { cacheWrite: s.cacheWriteIn } : {}), ...(s.thinking != null ? { thinking: s.thinking } : {}) } : null }; };
  const deltaTokens = (prev, cur) => {
    if (!cur) return null;
    if (!prev) return { ...cur };
    const out = {};
    for (const k of Object.keys(cur)) out[k] = Math.max(0, (cur[k] ?? 0) - (prev[k] ?? 0));
    return out;
  };
  const effort = author.effort && author.effort !== 'n/a' ? author.effort : null;
  if (author.cli === 'claude' || author.cli === 'mlx') {
    const isMlx = author.cli === 'mlx';
    const content = [{ type: 'text', text }, ...images.map(f => ({ type: 'image', source: { type: 'base64', media_type: mediaOf(f), data: fs.readFileSync(f).toString('base64') } }))];
    const mlxEnv = isMlx ? {
      ANTHROPIC_BASE_URL: process.env.RAPID_MLX_URL ?? 'http://127.0.0.1:7659',
      ANTHROPIC_AUTH_TOKEN: 'rapid-mlx',
      ANTHROPIC_API_KEY: 'rapid-mlx',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    } : {};
    return { cmd: 'claude', env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...mlxEnv }, ...(isMlx ? { serial: true } : {}),
      args: ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', author.id, ...(effort && !isMlx ? ['--effort', effort] : []), '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--setting-sources', 'project', ...(resume ? ['--resume', state.uuid] : ['--session-id', state.uuid])],
      stdin: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n',
      parse: out => {
        const got = split(author.cli, out), total = got.costUSD;
        if (isMlx) got.costUSD = 0;
        else if (total != null) { got.costUSD = +(resume ? Math.max(0, total - (state.costSoFar ?? 0)) : total).toFixed(6); state.costSoFar = total; }
        return { ...got, id: state.uuid };
      } };
  }
  if (author.cli === 'codex') {
    const pics = images.flatMap(f => ['-i', f]);
    return { cmd: 'codex', env: {}, unset: ['DO_NOT_TRACK'],
      args: ['exec', '--json', '-m', author.id, ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []), '-s', 'read-only', '--skip-git-repo-check', '-C', cwd, ...(resume ? ['resume', state.id, ...pics, '--', text] : [...pics, '--', text])],
      parse: out => {
        let id = state.id ?? null;
        for (const l of out.split('\n')) { try { const d = JSON.parse(l); if (d.type === 'thread.started' && d.thread_id) id = d.thread_id; } catch { /* not an event */ } }
        // codex exec resume emits cumulative thread totals in turn.completed; subtract prior totals so rounds never double-count
        const got = split('codex', out), raw = got.tokens;
        if (raw) {
          const prev = resume ? state.codexSoFar : null;
          got.tokens = deltaTokens(prev, raw);
          state.codexSoFar = raw;
        }
        return { ...got, id };
      } };
  }
  if (author.cli === 'agy') {
    const rel = images.map(f => path.relative(cwd, f)), allow = images.flatMap(f => [`read_file(${f})`, `read_file(${path.relative(cwd, f)})`]);
    return { cmd: 'agy', env: { DO_NOT_TRACK: '1' }, serial: true,
      args: ['--settings', JSON.stringify({ permissions: { allow } }), '-p', `${rel.length ? `Open each of these pictures directly before answering (${rel.map(f => `\`${f}\``).join(', ')}); use no shell and no other tool; answer in one reply.\n\n` : 'Use no shell and no tool; answer in one reply.\n\n'}${text}`, '--model', author.id, '--mode', 'plan', '--sandbox', '--output-format', 'stream-json', '--print-timeout', '0', ...(resume ? ['--conversation', state.id] : [])],
      parse: out => {
        let id = state.id ?? null;
        const reads = new Map();
        for (const l of out.split('\n')) {
          let d; try { d = JSON.parse(l); } catch { continue; }
          const c = d.conversation_id ?? d.init?.conversation_id; if (c) id = c;
          const s = d.step_update;
          if (d.event !== 'step_update' || s?.step_type !== 'tool' || s.step_index == null) continue;
          const prev = reads.get(s.step_index) ?? {}, par = s.tool_info?.parameters ?? {};
          const file = Object.entries(par).find(([k, v]) => typeof v === 'string' && /^(path|file_?path|absolute_?path|target_?file)$/i.test(k))?.[1];
          reads.set(s.step_index, { name: s.tool_name ?? s.tool_info?.name ?? prev.name, file: file ?? prev.file, state: s.state ?? prev.state });
        }
        const canonical = f => { const resolved = path.resolve(cwd, f); try { return fs.realpathSync(resolved); } catch { return resolved; } };
        const opened = new Set([...reads.values()].filter(r => r.name === 'read_file' && r.state === 'DONE' && r.file).map(r => canonical(r.file)));
        return { ...split('agy', out), id, readImages: images.filter(f => opened.has(canonical(f))) };
      } };
  }
  if (author.cli === 'muse') {
    const promptFile = path.join(cwd, `prompt-${crypto.randomBytes(4).toString('hex')}.txt`);
    return { cmd: 'muse', env: {}, before: () => fs.writeFileSync(promptFile, text),
      args: ['exec', '--model', author.id, ...(effort ? ['--effort', effort] : []), '--contributor-mode', 'off', '--no-foreign-personal-context', '--disable-web-tools', '--disable-reminders', '--disable-shell', '--disable-write', '--disable-request-user-input', '--session-id', state.uuid, ...images.flatMap(f => ['--image', f]), '--prompt-file', promptFile],
      // read full token split (fresh/cached/output/thinking) from Muse's session.jsonl with cumulative delta tracking; fall back to museUsage
      parse: out => {
        fs.writeFileSync(path.join(cwd, 'muse-session.txt'), state.uuid + '\n');
        const logRoot = museFiles(os.homedir()).sessions;
        const logFile = transcriptFile({ log: { root: logRoot, id: state.uuid } }, '');
        if (logFile && fs.existsSync(logFile)) {
          const got = split('muse', fs.readFileSync(logFile, 'utf8'));
          if (got.tokens) {
            const raw = got.tokens, prev = resume ? state.museSoFar : null;
            const d = deltaTokens(prev, raw);
            state.museSoFar = raw;
            return { text: out.trim(), costUSD: null, tokens: d, tokensTotal: (d.fresh ?? 0) + (d.cached ?? 0) + (d.output ?? 0), id: state.uuid };
          }
        }
        const u = museUsage(cwd);
        return { text: out.trim(), costUSD: null, tokens: null, tokensTotal: u.tokens ?? null, id: state.uuid };
      } };
  }
  throw new Error(`author ${author.key}: rounds cannot call "${author.cli}" (${Object.keys(ROUNDS_CLIS).join(', ')} can)`);
}

function launch(call, { cwd, outFile, errFile, minutes }) {
  return new Promise(resolve => {
    const env = { ...cleanEnv(), ...call.env }; for (const k of call.unset ?? []) delete env[k];
    const out = fs.openSync(outFile, 'w'), err = fs.openSync(errFile, 'w'), close = () => { fs.closeSync(out); fs.closeSync(err); };
    let child; try { call.before?.(); child = spawn(call.cmd, call.args, { cwd, env, stdio: [call.stdin != null ? 'pipe' : 'ignore', out, err] }); } catch (e) { close(); resolve({ exit: null, error: e.message }); return; }
    if (call.stdin != null) { child.stdin.on('error', () => {}); child.stdin.end(call.stdin); }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, minutes * 60000);
    child.on('error', e => { clearTimeout(timer); close(); resolve({ exit: null, error: e.code === 'ENOENT' ? `\`${call.cmd}\` is not installed or not on PATH` : e.message }); });
    child.on('close', (code, signal) => { clearTimeout(timer); close(); resolve({ exit: code, timedOut, error: timedOut ? `reply exceeded ${minutes.toFixed(2)} minutes` : signal ? `ended by ${signal}` : null }); });
  });
}

const whichReal = name => { try { return fs.realpathSync(execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim()); } catch { return null; } };
/**
 * The seatbelt profile of a round's command (session.mjs seatbelt): {profile, readable, write}. The home folder,
 * /Users and /Volumes are hidden; read again are the command's program and its sign-in only. claude keeps the
 * conversation it resumes under ~/.claude (its sign-in is the login keychain, named for its settings folder: a folder
 * of its own would sign it out); it has no tool in a round, so what lies there is not within its reach.
 */
export function roundsProfile(author, { home, cwd, isoHome, codexHome = null, agyHome = null, deny = [] }) {
  const real = d => { try { return fs.realpathSync(d); } catch { return d; } };
  const kc = path.join(home, 'Library', 'Keychains'), bin = whichReal(author.cli === 'mlx' ? 'claude' : author.cli);
  const own = { read: [], write: [] };
  if (author.cli === 'claude' || author.cli === 'mlx') { own.read.push(path.join(home, '.claude'), path.join(home, '.claude.json'), kc); own.write.push(path.join(home, '.claude'), path.join(home, '.claude.json')); }
  if (author.cli === 'codex' && codexHome) own.write.push(codexHome);
  if (author.cli === 'agy') { own.read.push(path.join(home, '.gemini'), path.join(home, 'Library', 'Application Support', 'antigravity'), kc); own.write.push(path.join(home, '.gemini')); if (agyHome) own.write.push(agyHome); }
  if (author.cli === 'muse') { const m = museFiles(home); own.read.push(...m.readable); own.write.push(...m.write); }
  const readable = [...new Set([...(bin ? [path.dirname(bin), bin] : []), ...own.read])];
  const write = [...new Set([cwd, isoHome, ...userCacheDir(), ...own.write])];
  const sbDeny = [...deny, path.join(home, '.gemini', 'antigravity-cli', 'conversations'), path.join(home, '.gemini', 'antigravity', 'conversations')];
  const profile = seatbelt({ deny: sbDeny, write, cwd, ownDirs: [isoHome], local: author.cli !== 'codex', gated: false, readable, hidden: [...new Set([home, real(home), '/Users', '/Volumes'])],
    metadata: [home, ...(bin ? [path.dirname(bin)] : []), ...(author.cli === 'muse' ? museFiles(home).metadata : [])] })
    // claude's own files beside its settings folder (~/.claude.json.lock, .backup) and its scratch under /private/tmp
    + (author.cli === 'claude' || author.cli === 'mlx' ? `\n(allow file-read* file-write* (regex #"^${real(home).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.claude\\.json"))\n(allow file-read* file-write* (regex #"^/private/tmp/claude-[0-9]+(/|$)"))` : '');
  return { profile, readable, write };
}

/** The transcript so far as one text, for a command that could not continue its conversation. */
function resent(history, text) {
  return `This conversation is continued in a fresh call; what was said so far follows, then the present message.\n\n${history.map((h, i) => `=== MESSAGE ${i} TO YOU ===\n${h.sent}\n\n=== YOUR ANSWER ${i} ===\n${h.reply}`).join('\n\n')}\n\n=== THE PRESENT MESSAGE ===\n${text}`;
}

/**
 * The asker of one level's conversation for `author`: ask({text, images, round}) -> {ok, text, error, seconds,
 * tokens, costUSD, continuedBy}. `dir`: where each round's output is kept (R<n>.out.txt, R<n>.err.txt, R<n>.call.json).
 * The model works in a temporary folder outside the repository that holds copies of the pictures only; close() removes it.
 * `slot(fn)`: how calls of this command wait for a place (agy: one at a time).
 */
export function roundsAsker(author, { dir, minutes = ROUND_MINUTES, run = launch, slot = fn => fn(), now = () => performance.now(), deny = [] }) {
  if (author.cli === 'dry') return dryModel(author);
  roundCall(author, { text: '', images: [], cwd: '', state: { uuid: 'x', id: 'x' }, resume: false });
  const cwd = ownTemp(`unpaint-rounds-${author.key}-`), state = { uuid: crypto.randomUUID(), id: null }, history = [], firstImages = [];
  const isoHome = ownTemp(`unpaint-iso-${author.key}-`);
  // its temporary folder is its own (under a profile nothing else of the shared temporary folder is writable)
  const isoTmp = path.join(isoHome, 'tmp'); fs.mkdirSync(isoTmp, { recursive: true });
  const home = os.homedir(), real = d => { try { return fs.realpathSync(d); } catch { return d; } };
  let codexHome = null, agyHome = null;
  if (author.cli === 'codex') {
    codexHome = path.join(isoHome, 'codex');
    fs.mkdirSync(codexHome, { recursive: true });
    const srcAuth = path.join(home, '.codex', 'auth.json');
    if (fs.existsSync(srcAuth)) fs.copyFileSync(srcAuth, path.join(codexHome, 'auth.json'));
  }
  if (author.cli === 'agy') {
    agyHome = path.join(isoHome, 'agy-home');
    const dst = path.join(agyHome, '.gemini', 'antigravity-cli');
    fs.mkdirSync(path.join(dst, 'conversations'), { recursive: true });
    // Symlink ~/Library/Keychains so macOS never prompts for a fresh Keychain under isolated HOME
    const realKc = path.join(home, 'Library', 'Keychains');
    if (fs.existsSync(realKc)) {
      fs.mkdirSync(path.join(agyHome, 'Library'), { recursive: true });
      fs.symlinkSync(realKc, path.join(agyHome, 'Library', 'Keychains'));
    }
    const src = path.join(home, '.gemini', 'antigravity-cli');
    for (const f of ['antigravity-oauth-token', 'settings.json', 'bin', 'builtin', 'installation_id', 'jetski_state.pbtxt']) {
      const p = path.join(src, f);
      if (fs.existsSync(p)) fs.symlinkSync(p, path.join(dst, f));
    }
  }
  // every command of a round runs under this harness's seatbelt (claude too, since 0.6.1): it reads nothing of the
  // repository or other sessions, writes only its folder, its own home and temporary folder (and what its sign-in
  // keeps), and of the home folder, other users and other volumes reads only its program and its sign-in
  const useSeatbelt = process.platform === 'darwin' && deny.length > 0 && ['codex', 'agy', 'muse', 'claude', 'mlx'].includes(author.cli) && fs.existsSync('/usr/bin/sandbox-exec');
  const sb = useSeatbelt ? roundsProfile(author, { home, cwd: real(cwd), isoHome: real(isoHome), codexHome: codexHome && real(codexHome), agyHome: agyHome && real(agyHome), deny: [...new Set(deny.flatMap(d => [d, real(d)]))] }) : null;
  const sbProfile = sb?.profile ?? null;
  fs.mkdirSync(dir, { recursive: true });
  const once = async ({ text, images, round, resume, stem, remaining, wallDeadline }) => {
    const rawCall = roundCall(author, { text, images, cwd, state, resume }), at = f => path.join(dir, `${stem}.${f}`);
    const extraEnv = { ...(sbProfile ? { TMPDIR: isoTmp, TMPPREFIX: path.join(isoTmp, 'zsh') } : {}), ...(codexHome ? { CODEX_HOME: codexHome } : {}), ...(agyHome ? { HOME: agyHome } : {}) };
    const call = sbProfile
      ? { ...rawCall, cmd: 'sandbox-exec', args: ['-p', sbProfile, rawCall.cmd, ...rawCall.args], env: { ...rawCall.env, ...extraEnv } }
      : { ...rawCall, env: { ...rawCall.env, ...extraEnv } };
    let modelMs = 0, clockStop = null;
    const done = await slot(async () => {
      const start = now(), wallMs = wallDeadline == null ? Infinity : wallDeadline - start;
      const limit = Math.min(remaining.roundMs, remaining.authorMs, wallMs);
      const reason = limit === wallMs ? 'wall clock' : limit === remaining.authorMs ? 'author clock' : null;
      if (limit <= 0) { clockStop = reason; return { exit: null, error: 'no reply time remains' }; }
      const result = await run(call, { cwd, outFile: at('out.txt'), errFile: at('err.txt'), minutes: limit / 60000 });
      modelMs = now() - start;
      if (result.timedOut) clockStop = reason;
      return result;
    });
    const seconds = Math.round(modelMs / 1000), stdout = fs.existsSync(at('out.txt')) ? fs.readFileSync(at('out.txt'), 'utf8') : '';
    const got = call.parse(stdout), errTail = fs.existsSync(at('err.txt')) ? fs.readFileSync(at('err.txt'), 'utf8').trim().split('\n').slice(-3).join(' ').slice(0, 300) : '';
    let error = null;
    if (done.error) error = `the model could not be called: ${done.error} (needs ${ROUNDS_CLIS[author.cli]})`;
    else if (done.exit !== 0 || !got.text?.trim()) error = `the model's command ended with exit ${done.exit} and ${got.text?.trim() ? 'an answer' : 'no answer'}${errTail ? `: ${errTail}` : ''}`;
    if (!error && got.id) state.id = got.id;
    fs.writeFileSync(at('call.json'), JSON.stringify({ author: author.key, model: author.id, effort: author.effort ?? null, cli: author.cli, round, resume, command: [call.cmd, ...call.args.map(a => (a.length > 200 ? `<${a.length} characters>` : a.replaceAll(cwd, '<its folder>')))], seconds, exit: done.exit, tokens: got.tokens ?? null, tokensTotal: got.tokensTotal ?? null, costUSD: got.costUSD ?? null, ...(got.readImages ? { readImages: got.readImages.map(f => path.relative(cwd, f)) } : {}), error }, null, 1) + '\n');
    return { ok: !error, text: got.text ?? '', error, seconds, modelMs, clockStop, tokens: got.tokens ?? null, tokensTotal: got.tokensTotal ?? null, costUSD: got.costUSD ?? null, ...(got.readImages ? { readImages: got.readImages } : {}) };
  };
  const ask = async ({ text, images = [], round, maxMinutes = null, wallDeadline = null }) => {
    // the pictures as copies in its folder, named for the round
    const mine = images.map((f, i) => { const to = path.join(cwd, round === 0 ? path.basename(f) : `round-${round}-${i + 1}${path.extname(f)}`); fs.copyFileSync(f, to); return to; });
    if (round === 0) firstImages.push(...mine);
    // claude and muse continue under the id given them; codex and agy under the id their first call reported
    const canResume = author.cli === 'claude' || author.cli === 'mlx' || author.cli === 'muse' || Boolean(state.id);
    const remaining = { roundMs: minutes * 60000, authorMs: maxMinutes == null ? Infinity : maxMinutes * 60000 };
    let got = round > 0 && !canResume ? { ok: false, seconds: 0, modelMs: 0, error: 'the command reported no conversation id to continue' } : await once({ text, images: mine, round, resume: round > 0, stem: `R${round}`, remaining, wallDeadline }), continuedBy = round > 0 ? 'the command\'s own resume' : null;
    if (!got.ok && !got.clockStop && round > 0 && remaining.roundMs > got.modelMs) {
      // the command could not continue: once more as a fresh call that carries the transcript, and the record says so
      state.uuid = crypto.randomUUID(); state.id = null;
      const again = await once({ text: resent(history, text), images: [...firstImages, ...mine], round, resume: false, stem: `R${round}-resent`, remaining: { roundMs: remaining.roundMs - got.modelMs, authorMs: remaining.authorMs - got.modelMs }, wallDeadline });
      const modelMs = got.modelMs + again.modelMs;
      got = { ...again, modelMs, seconds: Math.round(modelMs / 1000), resumeError: got.error }; continuedBy = 'the transcript, sent again in a fresh call (the resume failed)';
    }
    if (got.ok) history.push({ sent: text, reply: got.text });
    return { ...got, ...(got.readImages ? { readImages: images.filter((f, i) => got.readImages.includes(mine[i])) } : {}), continuedBy };
  };
  ask.close = () => { releaseTemp(cwd); releaseTemp(isoHome); };
  return ask;
}

/**
 * The stand-in model: answers from a script of replies, no model called. `author.replies` is a list of texts or
 * functions (sent -> text); when it runs out, it says it is done. Its tokens are counted from the characters sent and
 * answered (four to a token), so a dry run's records are complete.
 */
export function dryModel(author) {
  let n = 0, sentSoFar = 0;
  const ask = async ({ text, images = [] }) => {
    const r = author.replies?.[n++], reply = typeof r === 'function' ? r({ text, images }) : r ?? '{"done": true}';
    const fresh = Math.round(text.length / 4) + 1000 * images.length, cached = sentSoFar; sentSoFar += fresh + Math.round(reply.length / 4);
    return { ok: true, text: reply, error: null, seconds: 0, tokens: { fresh, cached, output: Math.round(reply.length / 4) }, costUSD: null, continuedBy: n > 1 ? 'the stand-in keeps no conversation' : null };
  };
  ask.close = () => {};
  return ask;
}
