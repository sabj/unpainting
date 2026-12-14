// A lattice vertex has at most four incident edges. Native boundaries need no
// Map entry, object or adjacency array per edge/vertex.
export function boundaryGraph(labels, w, h) {
  const width = w + 1, vertices = width * (h + 1);
  let count = 0;
  const each = add => {
    for (let y = 0; y <= h; y++) for (let x = 0; x < w; x++) {
      const top = y ? labels[(y - 1) * w + x] : -1;
      const bottom = y < h ? labels[y * w + x] : -1;
      if (top !== bottom) add(y * width + x, y * width + x + 1, top, bottom);
    }
    for (let y = 0; y < h; y++) for (let x = 0; x <= w; x++) {
      const left = x ? labels[y * w + x - 1] : -1;
      const right = x < w ? labels[y * w + x] : -1;
      if (left !== right) add(y * width + x, (y + 1) * width + x, right, left);
    }
  };
  each(() => count++);
  const u = new Uint32Array(count), v = new Uint32Array(count);
  const left = new Int32Array(count), right = new Int32Array(count);
  const degree = new Uint8Array(vertices), adjacency = new Uint32Array(vertices * 4);
  let i = 0;
  each((a, b, l, r) => {
    u[i] = a; v[i] = b; left[i] = l; right[i] = r;
    adjacency[a * 4 + degree[a]++] = i;
    adjacency[b * 4 + degree[b]++] = i++;
  });
  return { count, u, v, left, right, degree, adjacency };
}
