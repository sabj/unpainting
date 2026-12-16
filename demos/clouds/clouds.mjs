// Cloud Studies page: controls, the sheet and its facts. The painting itself runs in worker.js.
//
// Every sky is kept as a film: the frames the worker posts while it paints (ImageBitmaps, which stay on the GPU) and
// the finished sheet, so a sky can be shown again at once. The page opens on a film shipped with the site (films/),
// and while it plays the worker paints the next sky in the background, so "Next sky" shows it straight away and
// starts on the one after. A typed seed, another kind of sky or a higher resolution is painted live. Without WebGPU
// the page plays the shipped films only.
import { REGIME_NAMES, LAND_NAMES, seedOf } from './sky.mjs';

// timing marks for headless checks (performance.getEntriesByType('mark'))
const mark = (name, detail) => { try { performance.mark(name, detail === undefined ? undefined : { detail }); } catch {} };
mark('p:module');

const $ = id => document.getElementById(id);
const canvas = $('painting'), ctx = canvas.getContext('2d', { alpha: false });
const cursorCanvas = $('cursor'), cctx = cursorCanvas.getContext('2d');
const params = new URLSearchParams(location.search);
const LAND_PHRASE = { downs: 'over the downs', sea: 'over the sea', mountains: 'over the mountains' };
const VALID_MODES = ['fast', 'live', 'hires', 'ultra'], DEFAULT_MODE = 'fast';
const SHIPPED = ['seed-7', 'seed-5', 'seed-27'];   // films/<name>/film.json; the first opens the page
const PLAY_MS = 150;            // a recorded frame's time on screen when a film is played back
const LIVE_FRAME_MS = 350;      // the worker's frame interval for a sky painted in view
const BACKGROUND_FRAME_MS = 600; // and for one painted ahead (fewer frames to keep)
const KEEP_FILMS = 4;           // films kept in memory (each about 30 frames of 720 x 480, on the GPU)

const state = {
  regime: ['auto', 'cumulus', 'strato', 'storm', 'breaking'].includes(params.get('regime')) ? params.get('regime') : 'auto',
  land: ['auto', 'downs', 'sea', 'mountains'].includes(params.get('land')) ? params.get('land') : 'auto',
  seed: params.get('seed') || '7',
  mode: VALID_MODES.includes(params.get('mode')) ? params.get('mode') : DEFAULT_MODE,
  gpu: params.get('physics') === 'cpu' ? false : null,   // null until the worker has looked for WebGPU
  job: 0,
};
const films = new Map();        // key -> film
const jobs = new Map();         // worker job id -> the film it is painting
let view = null;                // { film, i, timer }: the film on the sheet and how many of its frames are shown
let next = [];                  // films painted, or being painted, ahead for "Next sky"
let waiting = null;             // a film to paint once the worker has WebGPU
let shippedAt = 0;              // the next shipped film to show

// the sheet is blank paper until the first frame
ctx.fillStyle = '#f9f6ef'; ctx.fillRect(0, 0, canvas.width, canvas.height);

const worker = state.gpu === false ? null : window.cloudWorker ?? new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
if (worker) {
  worker.onerror = e => { setStage(`The painting worker failed: ${e.message || 'unknown error'}`); document.body.dataset.state = 'error'; console.error(e); };
  worker.onmessage = e => handle(e.data);
}

function setStage(text) { $('stage').textContent = text; }
const fmtS = ms => `${(ms / 1000).toFixed(1)} s`;
const keyOf = (seed, regime, land, mode) => `${seedOf(seed)}|${regime}|${land}|${mode}`;
const randomSeed = () => String(1 + Math.floor(Math.random() * 99999));

function syncControls() {
  for (const b of document.querySelectorAll('[data-regime]')) b.setAttribute('aria-pressed', String(b.dataset.regime === state.regime));
  $('resolution').value = state.mode;
  $('land').value = state.land;
  if (document.activeElement !== $('seed')) $('seed').value = state.seed;
}

function syncUrl() {
  const q = new URLSearchParams();
  q.set('seed', state.seed);
  if (state.regime !== 'auto') q.set('regime', state.regime);
  if (state.land !== 'auto') q.set('land', state.land);
  if (state.mode !== DEFAULT_MODE) q.set('mode', state.mode);
  if (params.get('physics') === 'cpu') q.set('physics', 'cpu');
  history.replaceState(null, '', `${location.pathname}?${q}`);
}

// ---- films ----

function newFilm(seed, regime, land, mode) {
  const film = { key: keyOf(seed, regime, land, mode), seed: String(seed), regime, land, mode, start: null, frames: [], final: null, done: null, error: null };
  films.delete(film.key); films.set(film.key, film);
  // forget the oldest films beyond KEEP_FILMS, except the one in view and the ones ahead or being painted
  for (const [k, f] of films) {
    if (films.size <= KEEP_FILMS) break;
    if (f === film || f === view?.film || next.includes(f) || [...jobs.values()].includes(f)) continue;
    films.delete(k); closeFilm(f);
  }
  return film;
}

function closeFilm(f) {
  for (const fr of [...f.frames, f.final]) if (fr) Promise.resolve(fr.bitmap).then(b => b?.close?.(), () => {});
}

/** Paint `film` in the worker, which drops whatever it was painting; `shown` paints it in view at the live frame rate. */
function paintFilm(film, { shown }) {
  if (!state.gpu) { waiting = film; return; }
  for (const f of jobs.values()) if (f !== film && !f.done) { films.delete(f.key); next = next.filter(x => x !== f); closeFilm(f); }
  jobs.clear();
  const id = ++state.job;
  jobs.set(id, film);
  worker.postMessage({ type: 'paint', id, seed: seedOf(film.seed), regime: film.regime, land: film.land, mode: film.mode, frameMs: shown ? LIVE_FRAME_MS : BACKGROUND_FRAME_MS });
}

/** A shipped film: its recorded frames (one video, a frame each 1/fps s) and finished sheet, decoded in turn. */
async function loadShipped(name) {
  const base = new URL(`./films/${name}/`, import.meta.url);
  const m = await (await fetch(new URL('film.json', base))).json();
  const film = newFilm(m.seed, m.regime, m.land, m.mode);
  Object.assign(film, { shipped: name, start: m.start, done: m.done });
  const clip = await fetch(new URL(m.video, base));
  if (!clip.ok) throw new Error(`${m.video}: ${clip.status}`);
  // seeking needs the whole clip in hand, since a server without range requests stays on the first frame
  const src = URL.createObjectURL(new Blob([await clip.arrayBuffer()], { type: 'video/mp4' }));
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto', src });
  let decoded = new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error(`could not play ${m.video}`)); });
  film.frames = m.frames.map((f, i) => ({ ...f, bitmap: decoded = decoded.then(async () => {
    video.currentTime = (i + 0.5) / m.fps;
    await new Promise(r => video.addEventListener('seeked', r, { once: true }));
    return createImageBitmap(video);
  }) }));
  decoded.finally(() => URL.revokeObjectURL(src)).catch(() => {});
  film.final = { bitmap: fetch(new URL(m.final, base)).then(r => r.blob()).then(b => createImageBitmap(b)) };
  return film;
}

// ---- the sheet ----

function show(film) {
  if (view?.timer) clearTimeout(view.timer);
  view = { film, i: 0, timer: 0, last: null };
  Object.assign(state, { seed: film.seed, regime: film.regime, land: film.land, mode: film.mode });
  syncControls(); syncUrl();
  document.body.dataset.state = 'painting';
  document.body.dataset.sheet = 'blank';
  $('download').disabled = true;
  $('progress').value = 0;
  $('clock').textContent = '';
  setStage(film.mode === 'hires' || film.mode === 'ultra' ? 'Laying out a high-resolution sheet…' : 'Laying out the paper…');
  if (film.start) showStart(film);
  tick();
}

function showStart(film) {
  const m = film.start, { spec } = m;
  $('title').textContent = `${REGIME_NAMES[spec.regime]} ${LAND_PHRASE[spec.land]}`;
  $('subtitle').textContent = `Seed ${film.seed} · sun ${describeSun(spec.sun)} · ${m.plan.strokes} strokes planned`;
  canvas.setAttribute('aria-label', `Watercolour sky: ${REGIME_NAMES[spec.regime].toLowerCase()} ${LAND_PHRASE[spec.land]}`);
  showFacts();
}

/** Show the film's next frame: recorded frames every PLAY_MS, then each new one as the worker sends it. */
async function tick() {
  const v = view;
  if (!v || v.busy) return;
  v.timer = 0;
  const { film } = v;
  if (v.i < film.frames.length) {
    const fr = film.frames[v.i];
    v.busy = true;
    const bitmap = await fr.bitmap;
    v.busy = false;
    if (view !== v) return;
    v.i++;
    drawFrame(bitmap, fr);
    if (v.i < film.frames.length || film.done) v.timer = setTimeout(tick, PLAY_MS);
  } else if (film.done && film.final) {
    v.busy = true;
    const bitmap = await film.final.bitmap;
    v.busy = false;
    if (view !== v) return;
    drawFrame(bitmap, null);
    showDone(film);
  } else if (film.error) {
    document.body.dataset.state = 'error';
    setStage(`Could not paint: ${film.error}`);
  }
}

function drawFrame(bitmap, fr) {
  for (const c of [canvas, cursorCanvas]) if (c.width !== bitmap.width || c.height !== bitmap.height) { c.width = bitmap.width; c.height = bitmap.height; }
  delete document.body.dataset.sheet;
  const kind = view.film.shipped ? 'film' : 'live';
  if (!view.marked?.[0]) { (view.marked ??= {})[0] = 1; mark(`p:${kind}0`); }
  if (fr?.strokes > 0 && !view.marked[1]) { view.marked[1] = 1; mark(`p:${kind}1`); }
  ctx.drawImage(bitmap, 0, 0);
  drawCursor(fr?.cursor);
  if (!fr) return;
  $('progress').value = fr.progress;
  setStage(fr.stage || 'Damping the sheet…');
  $('clock').textContent = `${Math.round(fr.progress * 100)}% · ${fmtS(fr.elapsedMs)}`;
  view.last = fr;
  showFacts();
}

function showDone(film) {
  document.body.dataset.state = 'done';
  mark(`p:${film.shipped ? 'film' : 'live'}Done`);
  drawCursor(null);
  $('progress').value = 1;
  $('download').disabled = false;
  setStage(`Dry · painted in ${fmtS(film.done.elapsedMs)}${film.shipped ? ', recorded' : ''}`);
  $('clock').textContent = `${canvas.width} × ${canvas.height} px`;
  view.last = null;
  showFacts();
  // a quiet hook for headless checks and for curious readers
  window.cloudStudy = { ...film.start, ...film.done, seed: film.seed, shipped: film.shipped ?? null, shownAt: Math.round(performance.now()) };
  feed();
}

function describeSun({ azimuth, altitude }) {
  const side = Math.abs(azimuth) < 8 ? 'ahead' : azimuth < 0 ? 'left' : 'right';
  return `${side === 'ahead' ? 'ahead' : `${Math.abs(azimuth)}° ${side}`}, ${altitude}° up`;
}

function showFacts() {
  const film = view?.film, s = film?.start; if (!s) return;
  const done = !view.last && view.i >= film.frames.length && film.done;
  const d = done ? film.done : view.last;
  const facts = [
    ['Clouds', REGIME_NAMES[s.spec.regime]],
    ['Landscape', LAND_NAMES[s.spec.land]],
    ['Sun', describeSun(s.spec.sun)],
    ['Horizon', `${s.spec.horizon} of 120 mm`],
    ['Strokes', `${d?.strokes ?? 0} of ${s.plan.strokes} (${s.plan.detailStrokes} fine) · ${s.plan.blots} blot`],
    ['Paint time', done ? fmtS(d.elapsedMs) : d ? `${fmtS(d.elapsedMs)}…` : '—'],
    ['Sheets', `${s.cell} mm washes${s.detailCell !== s.cell ? ` · ${s.detailCell} mm detail` : ''}${done ? ` → ${canvas.width} × ${canvas.height} px` : ''}`],
    ['Physics', s.backend === 'gpu' ? `WebGPU${s.gpuName ? ` · ${s.gpuName.split(' ').slice(0, 2).join(' ')}` : ''}${film.shipped ? ', recorded' : ''}` : `CPU${s.gpuReason ? ` (${s.gpuReason})` : ''}`],
  ];
  $('facts').replaceChildren(...facts.map(([k, v]) => { const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v; div.append(dt, dd); return div; }));
}

function drawCursor(c) {
  cctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
  if (!c) return;
  // the worker sends the brush as fractions of the sheet, whichever sheet (wash or fine) it is on
  c = { x: c.fx * cursorCanvas.width, y: c.fy * cursorCanvas.height, r: c.fr * cursorCanvas.width, flat: c.flat };
  const r = Math.max(2, c.r);
  cctx.save();
  cctx.lineWidth = Math.max(1, canvas.width / 600);
  cctx.strokeStyle = 'rgba(55,61,48,.55)';
  cctx.fillStyle = 'rgba(55,61,48,.06)';
  cctx.beginPath();
  if (c.flat) cctx.ellipse(c.x, c.y, r, r * 0.28, 0, 0, Math.PI * 2);
  else cctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  cctx.fill(); cctx.stroke();
  cctx.restore();
}

// ---- the worker ----

function handle(m) {
  if (m.type === 'ready') {
    state.gpu = m.backend === 'gpu';
    document.body.dataset.backend = m.backend;
    $('backend-note').textContent = state.gpu ? 'WebGPU physics' : 'No WebGPU in this browser: recorded skies';
    if (!state.gpu) { filmsOnly(); return; }
    if (waiting) { const film = waiting; waiting = null; paintFilm(film, { shown: view?.film === film }); }
    feed();
    return;
  }
  const film = jobs.get(m.id);
  if (!film) { m.bitmap?.close(); return; }
  if (m.type === 'start') {
    film.start = m;
    if (view?.film === film) showStart(film);
  } else if (m.type === 'frame') {
    const bitmap = m.bitmap ?? createImageBitmap(new ImageData(new Uint8ClampedArray(m.rgba.buffer), m.w, m.h));
    const fr = { bitmap, progress: m.progress, stage: m.stage, cursor: m.cursor, elapsedMs: m.elapsedMs, strokes: m.strokes };
    if (m.fine) film.final = fr; else film.frames.push(fr);
    if (view?.film === film && !view.timer) tick();
  } else if (m.type === 'done') {
    film.done = { elapsedMs: m.elapsedMs, strokes: m.stats.sweeps + m.stats.lifts, ms: Object.fromEntries(Object.entries(m.stats.ms).map(([k, v]) => [k, Math.round(v)])) };
    if (!film.final && film.frames.length) film.final = film.frames.pop();
    jobs.delete(m.id);
    console.info(`[clouds] seed ${film.seed}: ${film.start.spec.regime} over ${film.start.spec.land}, ${film.start.w}x${film.start.h} in ${m.elapsedMs} ms${view?.film === film ? '' : ', ahead'}`);
    if (view?.film === film && !view.timer) tick();
    feed();
  } else if (m.type === 'error') {
    film.error = m.message;
    jobs.delete(m.id);
    films.delete(film.key);
    next = next.filter(f => f !== film);
    if (view?.film === film && !view.timer) tick();
    console.error('[clouds]', m.message);
  }
}

/** Keep one sky painted ahead for "Next sky", while the worker is free and the page is in view. */
function feed() {
  if (!state.gpu || jobs.size || document.hidden) return;
  const mode = state.mode === 'hires' || state.mode === 'ultra' ? DEFAULT_MODE : state.mode;
  next = next.filter(f => !f.error && f.regime === state.regime && f.land === state.land && f.mode === mode);
  if (next.length) return;
  const film = newFilm(randomSeed(), state.regime, state.land, mode);
  next.push(film);
  paintFilm(film, { shown: false });
}
document.addEventListener('visibilitychange', feed);

/** Show the sky for the controls: from memory when it has been painted (or is being painted), otherwise live. */
function paint() {
  if (state.gpu === false) { filmsOnly(); return; }
  const known = films.get(keyOf(state.seed, state.regime, state.land, state.mode));
  if (known && !known.error) { next = next.filter(f => f !== known); show(known); feed(); return; }
  const film = newFilm(state.seed, state.regime, state.land, state.mode);
  show(film);
  paintFilm(film, { shown: true });
}

function nextSky() {
  // on a phone the button is below the sheet: bring the sheet into view
  const r = canvas.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) canvas.closest('.art-sheet').scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (state.gpu === false) { playShipped(); return; }
  const ahead = next.filter(f => f.regime === state.regime && f.land === state.land);
  // a sky finished ahead; else, on plain settings, a shipped one not yet seen; else the one being painted, live
  const film = ahead.find(f => f.done) ?? (plainSettings() && shippedAt < SHIPPED.length ? null : ahead[0]);
  if (film) { next = next.filter(f => f !== film); show(film); feed(); return; }
  if (plainSettings() && shippedAt < SHIPPED.length) { playShipped(); return; }
  state.seed = randomSeed();
  paint();
}
const plainSettings = () => state.regime === 'auto' && state.land === 'auto' && state.mode === DEFAULT_MODE;

async function playShipped() {
  const name = SHIPPED[shippedAt++ % SHIPPED.length];
  try { show(await loadShipped(name)); }
  catch (err) { setStage(`Could not load the recorded sky: ${err.message}`); console.error(err); }
}

function filmsOnly() {
  document.body.dataset.filmsOnly = 'true';
  if (!worker) $('backend-note').textContent = 'Recorded skies';
  for (const el of document.querySelectorAll('[data-regime], #land, #seed, #resolution, #hires')) el.disabled = true;
  if (!view?.film.shipped) playShipped();
}

// ---- controls ----
for (const b of document.querySelectorAll('[data-regime]')) b.addEventListener('click', () => { state.regime = b.dataset.regime; syncControls(); paint(); });
$('resolution').addEventListener('change', e => { state.mode = e.target.value; paint(); });
$('land').addEventListener('change', e => { state.land = e.target.value; paint(); });
$('seed').addEventListener('keydown', e => { if (e.key === 'Enter') { state.seed = e.target.value.trim() || '1'; paint(); } });
$('seed').addEventListener('change', e => { const v = e.target.value.trim() || '1'; if (v !== state.seed) { state.seed = v; paint(); } });
$('dice').addEventListener('click', nextSky);
$('next').addEventListener('click', nextSky);
$('hires').addEventListener('click', () => { state.mode = state.mode === 'hires' ? 'ultra' : 'hires'; syncControls(); paint(); });
$('download').addEventListener('click', () => {
  const film = view?.film; if (!film?.start) return;
  canvas.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `cloud-study-${film.seed}-${film.start.spec.regime}-${film.start.spec.land}-${canvas.width}x${canvas.height}.png`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
});

// Open on the first shipped film unless the address asks for another sky, which is painted live.
syncControls();
worker?.postMessage({ type: 'warm', mode: state.mode });
const plain = !params.has('regime') && !params.has('land') && !params.has('mode') && (params.get('seed') ?? '7') === '7';
if (!worker) filmsOnly();
else if (plain) playShipped();
else { const film = newFilm(state.seed, state.regime, state.land, state.mode); show(film); paintFilm(film, { shown: true }); }

/** For making the shipped films (scripts/lab/clouds-films.mjs): the film in view, its frames as PNGs. */
window.cloudFilm = {
  async export() {
    const film = view.film;
    const encode = async (b, type, quality) => { const c = new OffscreenCanvas(b.width, b.height); c.getContext('2d').drawImage(b, 0, 0); return c.convertToBlob({ type, quality }); };
    const dataUrl = blob => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    const frames = [], pngs = [];
    for (const fr of film.frames) {
      pngs.push(await dataUrl(await encode(await fr.bitmap, 'image/png')));
      frames.push({ progress: +fr.progress.toFixed(4), stage: fr.stage, cursor: fr.cursor, elapsedMs: fr.elapsedMs, strokes: fr.strokes });
    }
    const final = await dataUrl(await encode(await film.final.bitmap, 'image/webp', 0.92));
    const { spec, plan, w, h, cell, detailCell, backend, gpuName } = film.start;
    const manifest = { seed: film.seed, regime: film.regime, land: film.land, mode: film.mode, start: { spec, plan, w, h, cell, detailCell, backend, gpuName }, done: film.done, frames };
    return { manifest, pngs, final };
  },
};
