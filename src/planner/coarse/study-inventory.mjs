// Exact native components are observations, not one heap object per colour
// sample. Keep their membership in contiguous typed storage; materialise only
// the feature being read. No size, contrast or sampling gate is involved.
export function studyInventory(rgb, w, h, formIds = null) {
  const n = w * h, labels = new Uint32Array(n), cells = new Uint32Array(n);
  const offsets = new Uint32Array(n + 1);
  let count = 0, tail = 0;
  for (let start = 0; start < n; start++) {
    if (labels[start]) continue;
    const id = ++count, begin = tail, s = start * 3, form = formIds?.[start];
    offsets[id - 1] = begin;
    cells[tail++] = start; labels[start] = id;
    for (let head = begin; head < tail; head++) {
      const q = cells[head], x = q % w;
      const visit = j => {
        if (j < 0 || j >= n || labels[j] || (formIds && formIds[j] !== form)) return;
        const p = j * 3;
        if (rgb[p] !== rgb[s] || rgb[p + 1] !== rgb[s + 1] || rgb[p + 2] !== rgb[s + 2]) return;
        labels[j] = id; cells[tail++] = j;
      };
      if (x) visit(q - 1);
      if (x + 1 < w) visit(q + 1);
      visit(q - w); visit(q + w);
    }
  }
  offsets[count] = tail;
  return {
    count, labels, cells, offsets: offsets.subarray(0, count + 1),
    *features(salt = 0) {
      for (let i = 0; i < count; i++) {
        const part = cells.subarray(offsets[i], offsets[i + 1]), start = part[0], s = start * 3;
        yield { id: `${salt}:${start}`, colour: [rgb[s], rgb[s + 1], rgb[s + 2]], cells: part };
      }
    },
  };
}
