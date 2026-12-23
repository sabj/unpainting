// Whether the model's own image viewer can open the pictures of its session. The eyes-only rule (eyes-only.mjs) lets one
// program read them; when the command that starts is another copy of that program, every look is refused and the session
// goes on blind. On 21 Dec ten paintings were made that way and scored. So: the viewer is tried under the session's own
// profile before the model is started (checkViewer), and a refusal in the transcript stops the session (viewerRefusals).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

const REFUSED = /operation not permitted|permission denied|access denied|EPERM|EACCES/i;
const VIEWERS = new Set(['Read', 'read_file', 'view_file', 'view_image']);
const LOOK_OR_SEE = /^(looks\/\d+\/(beside|stages)\.png|sees\/\d+(-studies)?\.png)$/;

/**
 * The session's pictures its own viewer was refused and has not opened since (a picture came back, not only words): [{file, said}]. `steps`: readTranscript()'s
 * steps; `pictures`: eyesOnlyOf(); `own`: the folder's paths. Not counted: a missing file, a search (its program is
 * another one, and is meant to be refused), and a refused file that is no picture of the session.
 */
export function viewerRefusals({ steps = [], pictures = [], own = [] }) {
  const plain = f => path.normalize(String(f).trim()).replace(/^\/private(?=\/(var|tmp)\/)/, '');
  const roots = own.filter(Boolean).map(o => plain(o).replace(/\/+$/, '') + '/'), known = new Set(pictures), shut = new Map();
  for (const s of steps) {
    if (!VIEWERS.has(s.tool) || s.output == null) continue;
    const at = plain(s.text), root = roots.find(o => at.startsWith(o)), file = root ? at.slice(root.length) : at;
    if (!known.has(file) && !LOOK_OR_SEE.test(file)) continue;
    const said = s.failed || s.denied?.length ? [...(s.denied ?? []), ...String(s.output).split('\n')].find(l => REFUSED.test(l)) : null;
    if (said) shut.set(file, { file, said: String(said).slice(0, 300) }); else if (!s.failed && s.pictures !== 0) shut.delete(file); // a command whose log does not say (null) is taken at its word
  }
  return [...shut.values()];
}

/**
 * runSession's `stop`, from `refusals()`: a refusal still standing `afterMs` after it was first seen ends the session (a
 * viewer that opens the picture on a second try is healthy). kept(): the refusals it was ended for, or null.
 */
export function refusalWatch(refusals, { afterMs = 20000, now = Date.now } = {}) {
  // each picture has its own clock: one that recovers gives no time to, and takes none from, another
  const since = new Map(); let kept = null;
  return { kept: () => kept, stop: () => {
    if (kept) return 'pictures refused';
    const r = refusals(), names = new Set(r.map(x => x.file)), t = now();
    for (const f of [...since.keys()]) if (!names.has(f)) since.delete(f);
    for (const f of names) if (!since.has(f)) since.set(f, t);
    if (![...since.values()].some(at => t - at >= afterMs)) return null;
    kept = r; return 'pictures refused';
  } };
}

export const refusalWords = r => `the session's own image viewer was refused ${r.length} of its pictures (${[...new Set(r.map(x => x.file))].slice(0, 4).join(', ')}): the artist cannot see its work, so nothing of this session is painted or scored`;

/** A stand-in for the model's service on loopback: it asks the command to Read `files`, one a turn, and keeps what comes back for each. */
function standIn(files) {
  const got = new Map(), idOf = i => `toolu_viewer_${i}`;
  const server = http.createServer((q, res) => {
    let body = ''; q.on('data', c => { body += c; }); q.on('end', () => {
      if (!q.url.startsWith('/v1/messages') || q.url.includes('count_tokens')) { res.writeHead(404, { 'content-type': 'application/json' }).end('{}'); return; }
      let ask = {}; try { ask = JSON.parse(body); } catch { /* answered as an empty request */ }
      for (const m of ask.messages ?? []) for (const b of Array.isArray(m.content) ? m.content : []) if (b.type === 'tool_result' && String(b.tool_use_id).startsWith('toolu_viewer_')) got.set(b.tool_use_id, b);
      const main = (ask.tools ?? []).some(t => t.name === 'Read'), at = got.size, read = main && at < files.length;
      const blocks = read ? [{ start: { type: 'tool_use', id: idOf(at), name: 'Read', input: {} }, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: files[at] }) } }] : [{ start: { type: 'text', text: '' }, delta: { type: 'text_delta', text: 'done' } }];
      res.writeHead(200, { 'content-type': 'text/event-stream' }); const say = d => res.write(`event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
      say({ type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: ask.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      blocks.forEach((b, index) => { say({ type: 'content_block_start', index, content_block: b.start }); say({ type: 'content_block_delta', index, delta: b.delta }); say({ type: 'content_block_stop', index }); });
      say({ type: 'message_delta', delta: { stop_reason: read ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }); say({ type: 'message_stop' }); res.end();
    });
  });
  const opened = i => { const b = got.get(idOf(i)); return { file: files[i], opened: !b?.is_error && Array.isArray(b?.content) && b.content.some(c => c.type === 'image' && c.source?.data?.length > 0), said: b ? (typeof b.content === 'string' ? b.content : (b.content ?? []).map(c => c.text ?? '').join(' ')).slice(0, 300) : 'no answer' }; };
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, results: () => files.map((_, i) => opened(i)), stop: () => new Promise(done => { server.closeAllConnections(); server.close(done); }) })); });
}

/**
 * The claude command of `call` (sessionCall) is started once under the session's own profile and environment, its
 * service replaced by a stand-in on this machine, and asked to open `files`. No model is called. Resolves
 * {checked: true, opened: [file]}; throws when any is not opened. Other commands have no stand-in: {checked: false}
 * (their --preflight opens a picture with the model, and viewerRefusals watches the session).
 */
export async function checkViewer(call, { cli, cwd, files, env, waitMs = 180000 }) {
  if (!['claude', 'mlx'].includes(cli) || !files.length) return { checked: false, why: ['claude', 'mlx'].includes(cli) ? 'the session has no pictures' : `no stand-in for the ${cli} service` };
  const service = await standIn(files.map(f => path.join(cwd, f)));
  let err = '', exit = null;
  try {
    const at = call.args.indexOf('stream-json'), args = [...call.args], typed = at > 0 && args[at - 1] === '--input-format';
    if (!typed) args[args.indexOf('-p', args.indexOf('-p') + 1) + 1] = 'open the pictures';
    const mine = { ...env, ...call.env, ANTHROPIC_BASE_URL: service.url, ANTHROPIC_API_KEY: 'viewer-check', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
    // nothing of the check goes through the session's own gate, whose record is the session's
    for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'ANTHROPIC_AUTH_TOKEN']) delete mine[k];
    exit = await new Promise(resolve => {
      const child = spawn(call.cmd, args, { cwd, env: mine, stdio: ['pipe', 'ignore', 'pipe'], detached: true });
      const end = sig => { try { process.kill(-child.pid, sig); } catch { /* gone */ } }, timer = setTimeout(() => end('SIGKILL'), waitMs);
      child.stderr.on('data', d => { err = (err + d).slice(-600); }); child.stdin.on('error', () => {});
      child.stdin.end(typed ? JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'open the pictures' }] } }) + '\n' : '');
      child.on('error', e => { clearTimeout(timer); err += e.message; resolve(null); });
      child.on('close', code => { clearTimeout(timer); end('SIGKILL'); resolve(code); });
    });
    const shut = service.results().filter(r => !r.opened);
    if (!shut.length && exit !== 0) throw new Error(`the model's own image viewer was tried and its command did not end well (exit ${exit}${err ? `; ${err.trim().slice(-200)}` : ''}); the session is not started`);
    if (shut.length) throw new Error(`the model's own image viewer cannot open ${shut.length} of ${files.length} pictures under the session's sandbox (${path.relative(cwd, shut[0].file)}: ${shut[0].said}; exit ${exit}${err ? `; ${err.trim().slice(-200)}` : ''}); the session is not started`);
    return { checked: true, opened: files };
  } finally {
    await service.stop();
    // what the command kept of the pictures it opened goes, or the session is not started: it begins with empty scratch folders
    for (const d of call.scratch ?? []) for (const f of (() => { try { return fs.readdirSync(d); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } })()) fs.rmSync(path.join(d, f), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
