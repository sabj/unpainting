// Cloud Studies page: controls, the live sheet and its facts. The painting itself runs in worker.js.
import { REGIME_NAMES, LAND_NAMES, seedOf } from './sky.mjs';

const $ = id => document.getElementById(id);
const canvas = $('painting'), ctx = canvas.getContext('2d', { alpha: false });
const cursorCanvas = $('cursor'), cctx = cursorCanvas.getContext('2d');
const params = new URLSearchParams(location.search);
const LAND_PHRASE = { downs: 'over the downs', sea: 'over the sea', mountains: 'over the mountains' };
const BACKEND_NAME = { gpu: 'WebGPU', cpu: 'CPU' };

const VALID_MODES = ['fast', 'live', 'hires', 'ultra'];
const state = {
  regime: ['auto', 'cumulus', 'strato', 'storm', 'breaking'].includes(params.get('regime')) ? params.get('regime') : 'auto',
  land: ['auto', 'downs', 'sea', 'mountains'].includes(params.get('land')) ? params.get('land') : 'auto',
  seed: params.get('seed') || String(7),
  mode: VALID_MODES.includes(params.get('mode')) ? params.get('mode') : 'live',
  backend: params.get('physics') === 'cpu' ? 'cpu' : 'auto',
  job: 0, painting: false, start: null, last: null, t0: 0,
};

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.onerror = e => { setStage(`The painting worker failed: ${e.message || 'unknown error'}`); document.body.dataset.state = 'error'; console.error(e); };
worker.onmessage = e => handle(e.data);

function setStage(text) { $('stage').textContent = text; }
const fmtS = ms => `${(ms / 1000).toFixed(1)} s`;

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
  if (state.mode !== 'live') q.set('mode', state.mode);
  if (state.backend === 'cpu') q.set('physics', 'cpu');
  history.replaceState(null, '', `${location.pathname}?${q}`);
}

function paint(mode = state.mode) {
  state.job++;
  state.painting = true; state.start = null; state.last = null; state.t0 = performance.now();
  document.body.dataset.state = 'painting';
  $('download').disabled = true;
  $('progress').value = 0;
  $('clock').textContent = '';
  setStage(mode === 'hires' || mode === 'ultra' ? 'Laying out a high-resolution sheet…' : 'Laying out the paper…');
  syncUrl();
  worker.postMessage({ type: 'paint', id: state.job, seed: seedOf(state.seed), regime: state.regime, land: state.land, mode, backend: state.backend });
}

function describeSun({ azimuth, altitude }) {
  const side = Math.abs(azimuth) < 8 ? 'ahead' : azimuth < 0 ? 'left' : 'right';
  return `${side === 'ahead' ? 'ahead' : `${Math.abs(azimuth)}° ${side}`}, ${altitude}° up`;
}

function showFacts() {
  const s = state.start; if (!s) return;
  const d = state.last;
  const facts = [
    ['Clouds', REGIME_NAMES[s.spec.regime]],
    ['Landscape', LAND_NAMES[s.spec.land]],
    ['Sun', describeSun(s.spec.sun)],
    ['Horizon', `${s.spec.horizon} of 120 mm`],
    ['Strokes', `${d?.strokes ?? 0} of ${s.plan.strokes} (${s.plan.detailStrokes} fine) · ${s.plan.blots} blot`],
    ['Paint time', d?.done ? fmtS(d.elapsedMs) : d ? `${fmtS(d.elapsedMs)}…` : '—'],
    ['Sheets', `${s.cell} mm washes${s.detailCell !== s.cell ? ` · ${s.detailCell} mm detail` : ''}${d?.done ? ` → ${canvas.width} × ${canvas.height} px` : ''}`],
    ['Physics', s.backend === 'gpu' ? `WebGPU${s.gpuName ? ` · ${s.gpuName.split(' ').slice(0, 2).join(' ')}` : ''}` : `CPU${s.gpuReason ? ` (${s.gpuReason})` : ''}`],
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

function handle(m) {
  if (m.type === 'ready') {
    $('backend-note').textContent = m.backend === 'gpu' ? 'WebGPU physics' : `CPU physics${m.gpuReason ? ` (${m.gpuReason})` : ''}`;
    document.body.dataset.backend = m.backend;
    return;
  }
  if (m.id !== state.job) return;
  if (m.type === 'start') {
    state.start = m;
    for (const c of [canvas, cursorCanvas]) { c.width = m.w; c.height = m.h; }
    ctx.fillStyle = '#f9f6ef'; ctx.fillRect(0, 0, m.w, m.h);
    const { spec } = m;
    $('title').textContent = `${REGIME_NAMES[spec.regime]} ${LAND_PHRASE[spec.land]}`;
    $('subtitle').textContent = `Seed ${state.seed} · sun ${describeSun(spec.sun)} · ${m.plan.strokes} strokes planned`;
    $('backend-note').textContent = m.backend === 'gpu' ? 'WebGPU physics' : 'CPU physics';
    document.body.dataset.backend = m.backend;
    canvas.setAttribute('aria-label', `Watercolour sky: ${REGIME_NAMES[spec.regime].toLowerCase()} ${LAND_PHRASE[spec.land]}`);
    setStage('Damping the sheet…');
    showFacts();
  } else if (m.type === 'pass') {
    setStage('Fine brushwork on the dried washes…');
  } else if (m.type === 'frame') {
    // live frames are one pixel a cell; the final frame is the 2x sub-cell finish
    if (canvas.width !== m.w || canvas.height !== m.h) { canvas.width = m.w; canvas.height = m.h; }
    ctx.putImageData(new ImageData(new Uint8ClampedArray(m.rgba.buffer), m.w, m.h), 0, 0);
    drawCursor(m.cursor);
    $('progress').value = m.progress;
    setStage(m.stage || 'Painting');
    $('clock').textContent = `${Math.round(m.progress * 100)}% · ${fmtS(m.elapsedMs)}`;
    state.last = { strokes: m.strokes, elapsedMs: m.elapsedMs };
    showFacts();
  } else if (m.type === 'done') {
    state.painting = false;
    state.last = { strokes: m.stats.sweeps + m.stats.lifts, elapsedMs: m.elapsedMs, done: true };
    document.body.dataset.state = 'done';
    drawCursor(null);
    $('progress').value = 1;
    $('download').disabled = false;
    setStage(`Dry · painted in ${fmtS(m.elapsedMs)}`);
    $('clock').textContent = `${canvas.width} × ${canvas.height} px`;
    showFacts();
    // a quiet hook for headless checks and for curious readers
    window.cloudStudy = { ...state.start, ...m, wallMs: Math.round(performance.now() - state.t0) };
    console.info(`[clouds] seed ${state.seed}: ${state.start.spec.regime} over ${state.start.spec.land}, ${state.start.w}x${state.start.h} on ${state.start.backend} in ${m.elapsedMs} ms`);
  } else if (m.type === 'error') {
    state.painting = false;
    document.body.dataset.state = 'error';
    setStage(`Could not paint: ${m.message}`);
    console.error('[clouds]', m.message);
  }
}

// ---- controls ----
for (const b of document.querySelectorAll('[data-regime]')) b.addEventListener('click', () => { state.regime = b.dataset.regime; syncControls(); paint(); });
$('resolution').addEventListener('change', e => { state.mode = e.target.value; paint(); });
$('land').addEventListener('change', e => { state.land = e.target.value; paint(); });
$('seed').addEventListener('keydown', e => { if (e.key === 'Enter') { state.seed = e.target.value.trim() || '1'; paint(); } });
$('seed').addEventListener('change', e => { const v = e.target.value.trim() || '1'; if (v !== state.seed) { state.seed = v; paint(); } });
$('dice').addEventListener('click', () => { state.seed = String(1 + Math.floor(Math.random() * 99999)); syncControls(); paint(); });
$('paint').addEventListener('click', () => paint());
$('hires').addEventListener('click', () => { state.mode = state.mode === 'hires' ? 'ultra' : 'hires'; syncControls(); paint(); });
$('download').addEventListener('click', () => {
  const s = state.start; if (!s) return;
  canvas.toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `cloud-study-${state.seed}-${s.spec.regime}-${s.spec.land}-${canvas.width}x${canvas.height}.png`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
});

syncControls();
worker.postMessage({ type: 'warm', mode: state.mode, backend: state.backend });
paint();
