// Keep the reader's fitted edges when a later passage occupies only part of a form.
// Each lattice edge owns a slice of the fitted chain; either neighbour uses that
// same slice, reversed. No polygon is rasterised and traced again to recover it.
export class FittedBoundary {
  constructor({ width = 0, height = 0 } = {}) {
    this.width = width;
    this.edges = new Map();
    if (!width || !height) { this.vertices = new Map(); return; }
    const xy = new Float64Array(width * height * 2).fill(NaN);
    this.seenEdges = new Uint8Array(width * height * 2);
    this.vertices = {
      has: v => !Number.isNaN(xy[v * 2]),
      get: v => Number.isNaN(xy[v * 2]) ? undefined : [xy[v * 2], xy[v * 2 + 1]],
      set: (v, p) => { xy[v * 2] = p[0]; xy[v * 2 + 1] = p[1]; },
    };
  }

  key(a, b) {
    if (!this.width) return a < b ? `${a}:${b}` : `${b}:${a}`;
    return Math.min(a, b) * 2 + (Math.abs(a - b) === 1 ? 0 : 1);
  }

  edge(a, b) {
    const key = this.key(a, b);
    if (this.seenEdges && !this.seenEdges[key]) return undefined;
    const points = this.edges.get(key) ?? (this.seenEdges ? [this.vertices.get(Math.min(a, b)), this.vertices.get(Math.max(a, b))] : undefined);
    return points && (a < b ? points : [...points].reverse());
  }

  remember(verts, raw, points) {
    const lengths = [0];
    for (let i = 1; i < points.length; i++) {
      lengths.push(lengths[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    const total = lengths.at(-1);
    const stations = [0];
    // Monotone nearest projections preserve the chain order at narrow openings.
    for (let i = 1; i < raw.length - 1; i++) {
      let best = Infinity, station = stations.at(-1);
      for (let j = 1; j < points.length; j++) {
        const len = lengths[j] - lengths[j - 1];
        if (!len || lengths[j] < stations.at(-1)) continue;
        const a = points[j - 1], b = points[j], p = raw[i];
        const t = Math.max(0, (stations.at(-1) - lengths[j - 1]) / len,
          Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len ** 2));
        const d = (p[0] - a[0] - t * (b[0] - a[0])) ** 2 + (p[1] - a[1] - t * (b[1] - a[1])) ** 2;
        if (d < best) { best = d; station = lengths[j - 1] + t * len; }
      }
      stations.push(station);
    }
    stations.push(total);
    let j = 1;
    const at = s => {
      while (j < points.length - 1 && lengths[j] < s) j++;
      const len = lengths[j] - lengths[j - 1];
      const t = len ? (s - lengths[j - 1]) / len : 0;
      return [points[j - 1][0] + t * (points[j][0] - points[j - 1][0]), points[j - 1][1] + t * (points[j][1] - points[j - 1][1])];
    };
    const mapped = stations.map(at);
    for (let i = 0; i < verts.length; i++) this.vertices.set(verts[i], mapped[i]);
    let k = 1;
    for (let i = 1; i < verts.length; i++) {
      const slice = [mapped[i - 1]];
      while (k < points.length - 1 && lengths[k] <= stations[i - 1]) k++;
      while (k < points.length - 1 && lengths[k] < stations[i]) slice.push(points[k++]);
      slice.push(mapped[i]);
      const a = verts[i - 1], b = verts[i];
      const key = this.key(a, b);
      if (this.seenEdges) this.seenEdges[key] = 1;
      // Most fitted lattice edges have only their two shared end stations.
      // Retain an extra record only where a fitted bend lies between them.
      if (!this.seenEdges || slice.length > 2) this.edges.set(key, a < b ? slice : slice.reverse());
    }
  }
}
