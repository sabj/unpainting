// Compare colour profiles normal to a wash boundary at the working brush scale.
// Each fit has its own RGB intercept and (except for flat) RGB amplitude.
// BIC pays for those parameters and for searching the position of a displaced step.
function readProfile(rgb, cells, split) {
  const n = cells.length, count = 3 * n;
  const sums = [0, 0, 0], coord = [0, 0, 0];
  let squares = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = rgb[3 * cells[i] + c];
      sums[c] += v;
      squares += v * v;
      coord[c] += (i - (n - 1) / 2) * v;
    }
  }
  const variance = squares - sums.reduce((s, v) => s + v * v / n, 0);
  // Uniform rounding within one 8-bit code has variance 1/12.
  const bic = (rss, params) => count * Math.log(Math.max(0, rss) / count + 1 / 12) + params * Math.log(count);
  let best = bic(variance, 3), kind = 'lost', offset = 0;
  const left = [0, 0, 0];
  for (let k = 1; k < n; k++) {
    let explained = 0;
    for (let c = 0; c < 3; c++) {
      left[c] += rgb[3 * cells[k - 1] + c];
      const centered = left[c] - sums[c] * k / n;
      explained += centered * centered * n / (k * (n - k));
    }
    const score = bic(variance - explained, k === split ? 6 : 7);
    if (score < best) {
      best = score;
      kind = 'held';
      offset = k - split;
    }
  }
  if (n > 2) {
    const explained = coord.reduce((s, v) => s + v * v, 0) / (n * (n * n - 1) / 12);
    if (bic(variance - explained, 6) < best) return { kind: 'softened', offset: 0 };
  }
  return { kind, offset };
}

function profileCells(labels, q, dx, dy, pw, ph, radius) {
  const x = q % pw, y = Math.floor(q / pw);
  const side = (start, step, id) => {
    const cells = [];
    for (let i = start; cells.length < radius; i += step) {
      const nx = x + dx * i, ny = y + dy * i;
      if (nx < 0 || nx >= pw || ny < 0 || ny >= ph) break;
      const cell = ny * pw + nx;
      if (labels[cell] !== id) break;
      cells.push(cell);
    }
    return cells;
  };
  const left = side(0, -1, labels[q]).reverse();
  return { cells: left.concat(side(1, 1, labels[q + dx + dy * pw])), split: left.length };
}

export function measureWashBoundaries({ labels, pw, ph, w, h, study, source, radius, regionCells }) {
  const pairs = new Map(), groups = new Map();
  function sample(q, dx, dy) {
    const r = q + dx + dy * pw, a = labels[q], b = labels[r];
    if (!a || !b || a === b) return;
    const { cells, split } = profileCells(labels, q, dx, dy, pw, ph, radius);
    const guide = readProfile(study, cells, split);
    const cue = source ? readProfile(source, cells, split) : guide;
    const key = a < b ? [a, b].join('/') : [b, a].join('/');
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push({ q, dx, dy, a, b, kind: cue.kind, shift: source && guide.kind === 'held' && cue.kind === 'held'
      ? (cue.offset - guide.offset) * (a < b ? 1 : -1) : null });
  }
  if (regionCells) {
    for (const q of regionCells) {
      const x = q % pw, y = Math.floor(q / pw);
      if (x > 0) sample(q, -1, 0);
      if (y > 0) sample(q, 0, -1);
      if (x + 1 < pw) sample(q, 1, 0);
      if (y + 1 < ph) sample(q, 0, 1);
    }
  } else {
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const q = y * pw + x;
      if (x + 1 < pw) sample(q, 1, 0);
      if (y + 1 < ph) sample(q, 0, 1);
    }
  }

  // Inverse of sampling the plan grid at each native pixel centre.
  const start = (i, native, coarse) => Math.ceil(i * native / coarse - 0.5);
  for (const samples of pairs.values()) {
    const shifts = samples.filter(s => s.shift != null).map(s => s.shift).sort((a, b) => a - b);
    const registration = shifts[Math.floor(shifts.length / 2)] ?? 0;
    for (const { q, dx, dy, a, b, kind, shift } of samples) {
      const x = q % pw, y = Math.floor(q / pw);
      const localShift = shift == null ? 0 : shift - registration;
      for (const [id, neighbor, side] of [[a, b, 0], [b, a, 1]]) {
        const spill = localShift * (id < neighbor ? 1 : -1) > 0;
        const intent = spill ? 'spill' : kind;
        const overrunCells = spill ? Math.round(Math.abs(localShift) * (dx ? w / pw : h / ph)) : 0;
        if (!groups.has(id)) groups.set(id, new Map());
        const key = [neighbor, intent, overrunCells].join('/');
        const edges = groups.get(id);
        if (!edges.has(key)) edges.set(key, { neighbor, kind: intent, overrunCells, cells: new Set() });
        const native = edges.get(key).cells;
        if (dx) {
          const nx = dx > 0 ? start(x + 1, w, pw) - 1 + side : start(x, w, pw) - side;
          for (let ny = start(y, h, ph); ny < start(y + 1, h, ph); ny++) native.add(ny * w + nx);
        } else {
          const ny = dy > 0 ? start(y + 1, h, ph) - 1 + side : start(y, h, ph) - side;
          for (let nx = start(x, w, pw); nx < start(x + 1, w, pw); nx++) native.add(ny * w + nx);
        }
      }
    }
  }
  const graph = new Map();
  for (const [id, edges] of groups) {
    const boundaries = Array.from(edges.values(), b => ({ ...b, cells: [...b.cells] }));
    const hard = new Set(), soft = new Set();
    for (const boundary of boundaries) {
      const selected = boundary.kind === 'held' ? hard : boundary.kind === 'softened' ? soft : null;
      if (selected) for (const cell of boundary.cells) selected.add(cell);
    }
    graph.set(id, { boundaries, hardCells: [...hard], softCells: [...soft].filter(q => !hard.has(q)) });
  }
  return graph;
}
