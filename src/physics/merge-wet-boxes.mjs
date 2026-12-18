// Merge inclusive bounds in place, keeping the earliest slot for each group.
// A union can reach a previously cleared box. Rescan only the changed union.
// Each merge removes one box, so at most 2n scans. Match lv_boxes in film-level-wgsl.
export function mergeWetBoxes(boxes) {
  for (let i = 0; i < boxes.length; i++) {
    let cur = i;
    for (;;) {
      let hit = -1;
      for (let j = 0; j < boxes.length; j++) {
        if (j === cur) continue;
        const A = boxes[cur], B = boxes[j];
        if (A[0] <= B[2] && B[0] <= A[2] && A[1] <= B[3] && B[1] <= A[3]) { hit = j; break; }
      }
      if (hit < 0) break;
      const a = Math.min(cur, hit), b = Math.max(cur, hit), A = boxes[a], B = boxes[b];
      boxes[a] = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.max(A[2], B[2]), Math.max(A[3], B[3])];
      boxes.splice(b, 1);
      if (b <= i) i--;
      cur = a;
    }
  }
  return boxes;
}
