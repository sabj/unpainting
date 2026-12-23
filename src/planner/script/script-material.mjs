// The position of a charge on the author's linear strength ramp.
export function washGrade(graded, strokes) {
  const a = graded.direction * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
  let min = Infinity, max = -Infinity;
  for (const st of strokes) for (const [x, y] of st.points) {
    const u = x * dx + y * dy;
    min = Math.min(min, u);
    max = Math.max(max, u);
  }
  return { dx, dy, min, span: max - min || 1, start: graded.start, end: graded.end };
}

function gradeAt(g, x, y) {
  const t = Math.max(0, Math.min(1, (x * g.dx + y * g.dy - g.min) / g.span));
  return g.start + (g.end - g.start) * t;
}

/** Mean strength along the contact travel, independent of point spacing. */
export function pathGrade(grade, points) {
  let sum = 0, length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    sum += d * gradeAt(grade, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    length += d;
  }
  return length ? sum / length : gradeAt(grade, ...points[0]);
}

export function gradeStrokes(grade, strokes) {
  return strokes.map(st => {
    const gradeMean = pathGrade(grade, st.points);
    // the ramp alone sets a graded lane's load: the hand's own rise and fall between dips turned it back partway
    return { ...st, charge: gradeMean, gradeMean };
  });
}

// Classify the boundary of the laid strokes by its outward normal. A short
// baseline smooths the one-cell steps of an oblique edge.
export function scriptEdges(mask, w, h, policy, soften, radius) {
  const hardCells = [], softCells = [];
  if (policy == null && soften == null) return { policy: 'found', hardCells, softCells };
  const side = soften ?? (policy === 'mixed' ? 'bottom' : null);
  const within = (x, y) => x >= 0 && x < w && y >= 0 && y < h && mask[y * w + x];
  const r = Math.max(1, Math.round(radius));
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w, y = Math.floor(i / w);
    if (within(x-1,y) && within(x+1,y) && within(x,y-1) && within(x,y+1)) continue;
    let dx = 0, dy = 0;
    for (let j = -r; j <= r; j++) {
      dx += Number(within(x-r,y+j)) - Number(within(x+r,y+j));
      dy += Number(within(x+j,y-r)) - Number(within(x+j,y+r));
    }
    const facing = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top');
    const soft = side ? facing === side : policy === 'lost';
    (soft ? softCells : hardCells).push(i);
  }
  return { policy: policy ?? 'mixed', hardCells, softCells };
}
