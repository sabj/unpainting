// Shared boundary graph fitting for coarse-plan.mjs.
import { GLAZE_STEP_L } from '../washes/touch-layer.mjs';
import { outlineLoops } from '../washes/wash-strokes.mjs';
import { FittedBoundary } from './boundary-cache.mjs';
import { boundaryGraph } from './boundary-graph.mjs';




/** Median sRGB of `cells` in `grid` using 256-bin histograms. */
function medianRgbOf(grid, cells) {
  const n = cells.length;
  if (!n) return [252, 251, 248];
  const hR = new Int32Array(256), hG = new Int32Array(256), hB = new Int32Array(256);
  for (let i = 0; i < n; i++) {
    const q3 = cells[i] * 3;
    hR[grid[q3]]++;
    hG[grid[q3 + 1]]++;
    hB[grid[q3 + 2]]++;
  }
  const mid = n >> 1;
  const pick = hist => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc > mid) return v;
    }
    return 255;
  };
  return [pick(hR), pick(hG), pick(hB)];
}

/** Quantile of an unsorted numeric array (returns copy-sorted value). */
function quantileOf(arr, f) {
  if (!arr.length) return 100;
  const s = Float32Array.from(arr).sort();
  return s[Math.max(0, Math.min(s.length - 1, Math.floor(f * (s.length - 1))))];
}

/** Fast separable box mean on a pw x ph float plane with radius r. */
function boxMean(src, pw, ph, r) {
  if (r <= 0) return Float32Array.from(src);
  const tmp = new Float32Array(pw * ph);
  const out = new Float32Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const row = y * pw;
    let sum = 0, cnt = 0;
    for (let x = 0; x <= Math.min(pw - 1, r); x++) { sum += src[row + x]; cnt++; }
    for (let x = 0; x < pw; x++) {
      tmp[row + x] = sum / cnt;
      const add = x + r + 1;
      const rem = x - r;
      if (add < pw) { sum += src[row + add]; cnt++; }
      if (rem >= 0) { sum -= src[row + rem]; cnt--; }
    }
  }
  for (let x = 0; x < pw; x++) {
    let sum = 0, cnt = 0;
    for (let y = 0; y <= Math.min(ph - 1, r); y++) { sum += tmp[y * pw + x]; cnt++; }
    for (let y = 0; y < ph; y++) {
      out[y * pw + x] = sum / cnt;
      const add = y + r + 1;
      const rem = y - r;
      if (add < ph) { sum += tmp[add * pw + x]; cnt++; }
      if (rem >= 0) { sum -= tmp[rem * pw + x]; cnt--; }
    }
  }
  return out;
}

/** Douglas-Peucker open polyline simplification (keeps endpoints). */
function simplifyOpen(pts, tol) {
  const n = pts.length;
  if (n <= 2) return pts;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b];
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const len = Math.hypot(dx, dy) || 1e-9;
    let worst = -1, wd = tol;
    for (let i = a + 1; i < b; i++) {
      const P = pts[i];
      const d = Math.abs((P[0] - A[0]) * dy - (P[1] - A[1]) * dx) / len;
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** Douglas-Peucker simplification for a closed loop (pts[0] === pts[n - 1]): split at farthest vertex from pts[0]. */
function simplifyClosed(pts, tol) {
  const n = pts.length;
  if (n <= 4) return pts;
  const ring = pts.slice(0, n - 1);
  let far = 1, fd = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const a = simplifyOpen(ring.slice(0, far + 1), tol);
  const b = simplifyOpen([...ring.slice(far), ring[0]], tol);
  return [...a, ...b.slice(1)];
}

/** Corner-preserving Chaikin smoothing on an open chain (endpoints fixed). */
function smoothOpen(pts, legMm) {
  if (pts.length <= 3) return pts;
  let P = pts;
  for (let pass = 0; pass < 2; pass++) {
    const n = P.length;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    for (let i = 1; i < n - 1; i++) {
      const a = P[i - 1], p = P[i], b = P[i + 1];
      const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      const la = Math.hypot(ux, uy), lb = Math.hypot(vx, vy);
      if (la >= legMm && lb >= legMm && (ux * vx + uy * vy) / (la * lb) < 0.57) keep[i] = 1;
    }
    const Q = [P[0]];
    for (let i = 0; i < n - 1; i++) {
      const a = P[i], b = P[i + 1];
      if (!keep[i] && i > 0) Q.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      else if (i > 0) Q.push(a);
      if (!keep[i + 1] && i + 1 < n - 1) Q.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    Q.push(P[n - 1]);
    P = Q;
  }
  return P;
}

/**
 * Step 1: Extract the planar shared-boundary graph of `regionMap` (0 = paper/background, 1..U = regions),
 * fit each shared edge chain ONCE anchored to s4 visible edges while rejecting any fit that crosses a reserve
 * or closes a narrow gap, and reassemble watertight polygon loops per region + soft-edge adjacency.
 */
export function fitSharedBoundaryGraph(regionMap, regionCount, pw, ph, mmX, { L4, A4, B4, reserveMask, smallestWashMm, tolMm, boundary = null, structuralGuide = null, onTighten = null }) {
  const W = pw + 1;
  // Build undirected canonical boundary edges between distinct labels (a < b), plus sheet border edges (b = -1).
  // Half-edge: u -> v with region `left` on its left (in screen coords: y down, clockwise around exterior) and `right` on its right.
  const graph = boundaryGraph(regionMap, pw, ph);
  const { count: edgeCount, u: edgeU, v: edgeV, left: edgeLeft, right: edgeRight, degree, adjacency } = graph;

  // Anchor vertices: degree !== 2 (junctions of >= 3 regions) or sheet-border corners.
  const isAnchor = v => {
    if (boundary?.vertices.has(v)) return true;
    const deg = degree[v];
    if (deg !== 2) return true;
    const vx = v % W, vy = (v / W) | 0;
    return (vx === 0 || vx === pw) && (vy === 0 || vy === ph);
  };

  const visited = new Uint8Array(edgeCount);
  const chains = [];
  const softPairs = new Set();
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  const nextEdgeFrom = (v, prevEdgeId, left, right) => {
    for (let i = 0; i < degree[v]; i++) {
      const eid = adjacency[v * 4 + i];
      if (eid === prevEdgeId || visited[eid]) continue;
      const l = edgeLeft[eid], r = edgeRight[eid];
      const samePair = (l === left && r === right) || (l === right && r === left);
      if (!samePair) continue;
      if (edgeU[eid] === v && l === left && r === right) return { eid, nextV: edgeV[eid] };
      if (edgeV[eid] === v && l === right && r === left) return { eid, nextV: edgeU[eid] };
    }
    return null;
  };

  const traceChain = (startEid, startV, nextV, left, right) => {
    const verts = [startV, nextV];
    visited[startEid] = 1;
    let curV = nextV, prevEid = startEid;
    while (!isAnchor(curV)) {
      const step = nextEdgeFrom(curV, prevEid, left, right);
      if (!step) break;
      visited[step.eid] = 1;
      verts.push(step.nextV);
      curV = step.nextV;
      prevEid = step.eid;
      if (curV === startV) break;
    }
    return verts;
  };

  // First trace all chains starting at anchor vertices
  for (let eid = 0; eid < edgeCount; eid++) {
    if (visited[eid]) continue;
    const e = { u: edgeU[eid], v: edgeV[eid], left: edgeLeft[eid], right: edgeRight[eid] };
    if (isAnchor(e.u)) {
      const verts = traceChain(eid, e.u, e.v, e.left, e.right);
      chains.push({ verts, left: e.left, right: e.right, closed: verts[0] === verts.at(-1) });
    } else if (isAnchor(e.v)) {
      const verts = traceChain(eid, e.v, e.u, e.right, e.left);
      chains.push({ verts, left: e.right, right: e.left, closed: verts[0] === verts.at(-1) });
    }
  }
  // Then trace closed loops with no anchor vertices
  for (let eid = 0; eid < edgeCount; eid++) {
    if (visited[eid]) continue;
    const e = { u: edgeU[eid], v: edgeV[eid], left: edgeLeft[eid], right: edgeRight[eid] };
    const verts = traceChain(eid, e.u, e.v, e.left, e.right);
    chains.push({ verts, left: e.left, right: e.right, closed: verts[0] === verts[verts.length - 1] });
  }

  // Fit each shared chain ONCE against s4, preserving reserves and narrow gaps.
  const sampleLab4 = (xMm, yMm) => {
    const gx = Math.max(0, Math.min(pw - 1, Math.floor(xMm / mmX)));
    const gy = Math.max(0, Math.min(ph - 1, Math.floor(yMm / mmX)));
    const q = gy * pw + gx;
    return [L4[q], A4[q], B4[q]];
  };
  const hitsReserve = (xMm, yMm, left = -1, right = -1) => {
    if (!reserveMask) return false;
    const gx = Math.max(0, Math.min(pw - 1, Math.floor(xMm / mmX)));
    const gy = Math.max(0, Math.min(ph - 1, Math.floor(yMm / mmX)));
    const q = gy * pw + gx;
    // A tinted light is a region on this very shared edge. It is not an
    // unrelated obstruction: rejecting its own cells rejected every subcell
    // fit along sloping lights and restored the square cell-wall staircase.
    const owner = regionMap[q];
    return reserveMask[q] === 1 && owner !== left && owner !== right;
  };

  const maxShiftMm = Math.min(1.0, 0.35 * smallestWashMm);
  const fitTol = Math.min(0.6, Math.max(tolMm, 0.25 * mmX));
  const stepCells = Math.max(1, Math.round(1.0 / mmX));

  for (const ch of chains) {
    const fixed = ch.verts.length === 2 && boundary?.edge(ch.verts[0], ch.verts[1]);
    if (fixed) { ch.pts = fixed; ch.soft = false; continue; }
    const rawPts = ch.verts.map(v => boundary?.vertices.get(v) ?? [(v % W) * mmX, ((v / W) | 0) * mmX]);
    const isBorder = ch.left < 0 || ch.right < 0;
    const touchesPaper = ch.left === 0 || ch.right === 0;
    let chainLen = 0;
    for (let i = 1; i < rawPts.length; i++) {
      chainLen += Math.hypot(rawPts[i][0] - rawPts[i - 1][0], rawPts[i][1] - rawPts[i - 1][1]);
    }
    if (isBorder || rawPts.length <= 2) {
      ch.pts = rawPts;
      ch.soft = false;
      continue;
    }

    // Measure coherent s4 contrast across this shared boundary
    let sumDL = 0, sumDC = 0, cnt = 0;
    const contactJumps = [];
    const probeOff = Math.max(1.2, 0.4 * smallestWashMm);
    for (let i = 1; i < rawPts.length - 1; i += stepCells) {
      const a = rawPts[Math.max(0, i - stepCells)], b = rawPts[Math.min(rawPts.length - 1, i + stepCells)];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const nx = -dy / len, ny = dx / len;
      const p = rawPts[i];
      const lA = sampleLab4(p[0] + nx * probeOff, p[1] + ny * probeOff);
      const lB = sampleLab4(p[0] - nx * probeOff, p[1] - ny * probeOff);
      // A large difference across a brush can be a gradual turn. Crispness
      // needs a resolved jump in s4 within that contact, not two different
      // endpoint values (which made every graded shore or mountain dry).
      let jump = 0;
      for (let d = -probeOff; d < probeOff; d += mmX) {
        const a = sampleLab4(p[0] + nx * d, p[1] + ny * d);
        const b = sampleLab4(p[0] + nx * (d + mmX), p[1] + ny * (d + mmX));
        jump = Math.max(jump, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      }
      contactJumps.push(jump);
      sumDL += Math.abs(lA[0] - lB[0]);
      sumDC += Math.hypot(lA[1] - lB[1], lA[2] - lB[2]);
      cnt++;
    }
    const meanDL = cnt ? sumDL / cnt : 0;
    const meanDC = cnt ? sumDC / cnt : 0;
    contactJumps.sort((a, b) => a - b);
    const isSoft = !touchesPaper && contactJumps.length > 0 && contactJumps[contactJumps.length >> 1] < GLAZE_STEP_L;
    ch.soft = isSoft;
    if (isSoft && ch.left > 0 && ch.right > 0) softPairs.add(pairKey(ch.left, ch.right));

    // Snap interior points to coherent s4 contrast ridge only when s4 has >= GLAZE_STEP_L (or >= 9 Cab) over >= 5 mm.
    let workPts = rawPts;
    if (!touchesPaper && chainLen > 0 && (meanDL >= GLAZE_STEP_L || meanDC >= 9.0)) {
      const snapped = rawPts.map(p => [p[0], p[1]]);
      let rejected = false;
      for (let i = 2; i < rawPts.length - 2; i += stepCells) {
        const a = rawPts[Math.max(0, i - stepCells)], b = rawPts[Math.min(rawPts.length - 1, i + stepCells)];
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
        if (len < 1e-6) continue;
        const nx = -dy / len, ny = dx / len;
        const p = rawPts[i];
        let bestS = 0, bestG = -1;
        for (let s = -maxShiftMm; s <= maxShiftMm + 1e-6; s += mmX) {
          const cx = p[0] + nx * s, cy = p[1] + ny * s;
          if (hitsReserve(cx, cy, ch.left, ch.right)) continue;
          // Follow this shared edge, not the stronger opposite flank of a
          // narrow light. Its two adjacent cell centres must keep their sides.
          const sideAt = sign => {
            const x = Math.max(0, Math.min(pw - 1, Math.floor((cx + sign * nx * mmX / 2) / mmX)));
            const y = Math.max(0, Math.min(ph - 1, Math.floor((cy + sign * ny * mmX / 2) / mmX)));
            return regionMap[y * pw + x];
          };
          if (sideAt(1) !== ch.right || sideAt(-1) !== ch.left) continue;
          const l1 = sampleLab4(cx + nx * mmX, cy + ny * mmX);
          const l2 = sampleLab4(cx - nx * mmX, cy - ny * mmX);
          const g = Math.hypot(l1[0] - l2[0], l1[1] - l2[1], l1[2] - l2[2]);
          if (g > bestG) { bestG = g; bestS = s; }
        }
        if (bestG >= GLAZE_STEP_L) {
          const nxP = p[0] + nx * bestS, nyP = p[1] + ny * bestS;
          if (hitsReserve(nxP, nyP, ch.left, ch.right)) { rejected = true; break; }
          snapped[i] = [nxP, nyP];
        }
      }
      if (!rejected) workPts = snapped;
    }

    const chainCells=structuralGuide?rawPts.map(([x,y])=>Math.min(ph-1,Math.max(0,Math.floor(y/mmX)))*pw+Math.min(pw-1,Math.max(0,Math.floor(x/mmX)))):null;
    const guided=structuralGuide?.roundMmFor(chainCells,fitTol)??{mm:fitTol,t:0,tightened:false};
    const localTol=guided.mm;
    const simp = ch.closed ? simplifyClosed(workPts, touchesPaper ? 0.5 * mmX : localTol) : simplifyOpen(workPts, touchesPaper ? 0.5 * mmX : localTol);
    // Paper-touching chains still get sub-cell Douglas-Peucker simplification (within 0.5 coarse cell)
    // so 0.75 mm staircase cell walls smooth into clean diagonals without crossing reserves.
    const smoothed = chainLen < smallestWashMm ? workPts : touchesPaper ? simp : smoothOpen(simp, Math.max(mmX,smallestWashMm*(1-.8*guided.t),4*localTol));
    // Safety gate: never cross a reserve cell
    let safe = true;
    if (reserveMask && !touchesPaper) {
      for (let i = 1; i < smoothed.length - 1; i++) {
        if (hitsReserve(smoothed[i][0], smoothed[i][1], ch.left, ch.right)) { safe = false; break; }
      }
    }
    const fallback = rawPts;
    ch.pts = (safe ? smoothed : fallback).map(p => [+p[0].toFixed(3), +p[1].toFixed(3)]);
    if(safe&&guided.tightened&&!touchesPaper&&chainLen>=smallestWashMm&&(ch.pts.length!==rawPts.length||ch.pts.some((p,i)=>p[0]!==+rawPts[i][0].toFixed(3)||p[1]!==+rawPts[i][1].toFixed(3))))onTighten?.();
  }

  // Reassemble closed loops for each region 1..regionCount from directed fitted chains.
  const regionChains = Array.from({ length: regionCount + 1 }, () => []);
  for (let ci = 0; ci < chains.length; ci++) {
    const ch = chains[ci];
    if (ch.right > 0) {
      regionChains[ch.right].push({ ci, start: ch.verts[0], end: ch.verts[ch.verts.length - 1], rev: false, soft: ch.soft });
    }
    if (ch.left > 0) {
      regionChains[ch.left].push({ ci, start: ch.verts[ch.verts.length - 1], end: ch.verts[0], rev: true, soft: ch.soft });
    }
  }

  const loopsByRegion = Array.from({ length: regionCount + 1 }, () => []), fitFailures = new Map();
  for (let r = 1; r <= regionCount; r++) {
    const list = regionChains[r];
    if (!list.length) continue;
    const byStart = new Map();
    for (let i = 0; i < list.length; i++) {
      let arr = byStart.get(list[i].start);
      if (!arr) { arr = []; byStart.set(list[i].start, arr); }
      arr.push(i);
    }
    const used = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      const pts = [];
      const soft = [];
      let cur = i, closed = false;
      const startV = list[i].start;
      for (let guard = 0; guard <= list.length; guard++) {
        used[cur] = 1;
        const item = list[cur];
        const cPts = chains[item.ci].pts;
        const seg = item.rev ? [...cPts].reverse() : cPts;
        const startIdx = pts.length ? 1 : 0;
        for (let k = startIdx; k < seg.length; k++) {
          pts.push(seg[k]);
          soft.push(item.soft);
        }
        if (item.end === startV) { closed = true; break; }
        const cands = byStart.get(item.end) ?? [];
        let nxt = -1;
        for (let k = 0; k < cands.length; k++) if (!used[cands[k]]) { nxt = cands[k]; break; }
        if (nxt < 0) break;
        cur = nxt;
      }
      if (!closed) { fitFailures.set(r, 'fitted chain did not close'); continue; }
      if (pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) {
        pts.pop();
        soft.pop();
      }
      if (pts.length >= 3) loopsByRegion[r].push({ points: pts, soft, closed: true });
      else fitFailures.set(r, 'fitted chain has fewer than three vertices');
    }
  }

  // Keep the complete original edge when fitting fails, with an explicit
  // diagnostic on every returned loop. Never substitute a one-cell square.
  for (const [r, reason] of fitFailures) {
    const box = {x0:pw,y0:ph,x1:-1,y1:-1};
    for(let q=0;q<regionMap.length;q++) if(regionMap[q]===r) {
      const x=q%pw,y=Math.floor(q/pw); box.x0=Math.min(box.x0,x);box.x1=Math.max(box.x1,x);box.y0=Math.min(box.y0,y);box.y1=Math.max(box.y1,y);
    }
    const raw = outlineLoops(regionMap,r,box,pw,ph,{cellMm:mmX,tolMm:0});
    if(!raw.length) throw Error(`original boundary is not executable for region ${r}: ${reason}`);
    loopsByRegion[r] = raw.map(l=>({...l,closed:true,fitFailure:reason}));
  }
  const fitted = boundary ?? new FittedBoundary({ width: W, height: ph + 1 });
  for (const ch of chains) {
    if (ch.verts.length === 2 && fitted.edge(ch.verts[0], ch.verts[1])) continue;
    fitted.remember(ch.verts, ch.verts.map(v => [(v % W) * mmX, ((v / W) | 0) * mmX]), ch.pts);
  }
  return { loopsByRegion, softPairs, pairKey, boundary: fitted, fitFailures };
}
