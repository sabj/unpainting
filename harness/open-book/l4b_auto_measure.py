"""L4B Auto: how the original itself shows each mark and each wash border.

    <python> l4b_auto_measure.py --original source.png --width-mm N --out measured.json
             [--catalogue catalogue.json] [--marks missing.json] [--plan value-plan.json]

For every mark (the catalogue's marks and drawing, or a proof's missing forms) the original is read across the
mark's path: how much darker than its lighter side the mark is (dl, L*), how much darker than its darker side
(dl_line), how wide the passage from the mark to its lighter side is (edge_mm: a written edge is a few tenths of a
millimetre, a wet gradation several), how wide the dark itself is (fwhm_mm), and its colour (on_rgb), its lighter
side's (light_rgb) and its darker side's (dark_rgb). For every wash of the code planner's plan, the share of its outline along which the original has
no crisp border (soft: a passage wider than SOFT_MM, or fainter than FAINT_L). For every catalogue region, the share
of it the original shows as near paper. One fixed parameter set; nothing is keyed to a subject.
"""
import argparse, json
import numpy as np, cv2

P = dict(PX_PER_MM=6.0, SMOOTH_MM=0.12, STEP_MM=0.5, OFF_MM=0.1, SIDE_NEAR_MM=0.6, SIDE_FAR_MM=2.0, LEAST_HALF_MM=0.3, SEEK_MM=0.3, LEAST_DL=1.5,
         WASH_STEP_MM=1.0, WASH_REACH_MM=3.0, WASH_SIDE_MM=1.5, SOFT_MM=1.5, FAINT_L=3.0, NEAR_PAPER_L=5.0, NEAR_PAPER_C=8.0)


def resample(path, step):
    p = np.asarray(path, np.float64)
    if len(p) < 2: return p, np.zeros((len(p), 2))
    seg = np.hypot(*np.diff(p, axis=0).T); s = np.concatenate([[0], np.cumsum(seg)])
    if s[-1] < 1e-6: return p[:1], np.zeros((1, 2))
    t = np.linspace(0, s[-1], max(2, int(round(s[-1] / step)) + 1))
    q = np.stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])], 1)
    d = np.gradient(q, axis=0); n = np.hypot(d[:, 0], d[:, 1]); n[n == 0] = 1
    return q, np.stack([-d[:, 1] / n, d[:, 0] / n], 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--original', required=True); ap.add_argument('--width-mm', type=float, required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--catalogue'); ap.add_argument('--marks'); ap.add_argument('--plan')
    a = ap.parse_args()
    src = cv2.imread(a.original, cv2.IMREAD_COLOR); h0, w0 = src.shape[:2]
    k = max(P['PX_PER_MM'], min(12.0, w0 / a.width_mm)); w = int(round(a.width_mm * k)); h = int(round(h0 * w / w0))
    img = cv2.resize(src, (w, h), interpolation=cv2.INTER_CUBIC if w > w0 else cv2.INTER_AREA)
    img = cv2.GaussianBlur(img, (0, 0), max(0.5, P['SMOOTH_MM'] * k))
    lab = cv2.cvtColor(img.astype(np.float32) / 255.0, cv2.COLOR_BGR2LAB); L = lab[:, :, 0]

    def profiles(pts, nrm, offs):
        x = (pts[:, None, 0] + nrm[:, None, 0] * offs[None, :]) * k; y = (pts[:, None, 1] + nrm[:, None, 1] * offs[None, :]) * k
        return x.astype(np.float32), y.astype(np.float32)

    def read(plane, x, y): return cv2.remap(plane, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    def measure(m):
        half = max(P['LEAST_HALF_MM'], float(m.get('width_mm') or 0.6) / 2)
        if m.get('path') and len(m['path']) >= 2: pts, nrm = resample(m['path'], P['STEP_MM'])
        else:
            c = m.get('center') or (m.get('path') or [[0, 0]])[0]; ang = np.arange(4) * np.pi / 4
            pts = np.repeat(np.asarray([c], np.float64), 4, 0); nrm = np.stack([np.cos(ang), np.sin(ang)], 1)
        if len(pts) < 1: return None
        reach = 2 * half + P['SEEK_MM'] + P['SIDE_FAR_MM'] + P['OFF_MM']; offs = np.arange(-reach, reach + 1e-6, P['OFF_MM']); n = len(offs); mid = n // 2
        x, y = profiles(pts, nrm, offs); prof = read(L, x, y)
        seek = int(round((half + P['SEEK_MM']) / P['OFF_MM'])); near = int(round((half + P['SIDE_NEAR_MM']) / P['OFF_MM'])); far = int(round((half + P['SIDE_FAR_MM']) / P['OFF_MM']))
        # the profiles are set dark on dark (each moved to its own darkest place near the path) and averaged along the
        # mark, so the paper's grain and the granulation of the paint do not read as a crisp edge
        rows, on = [], []
        for i in range(len(pts)):
            p = prof[i]; ic = mid - seek + int(np.argmin(p[mid - seek:mid + seek + 1])); lo_i = ic - far; hi_i = ic + far + 1
            if lo_i < 0 or hi_i > n: continue
            rows.append(p[lo_i:hi_i]); on.append(img[int(np.clip(round(float(y[i, ic])), 0, h - 1)), int(np.clip(round(float(x[i, ic])), 0, w - 1))])
        if not rows: return None
        q = np.median(np.asarray(rows), 0); lc = float(q[far]); sides = []
        for sgn in (-1, 1):
            r = q[far::sgn] if sgn > 0 else q[far::-1]; ls = float(np.median(r[near:])); c = ls - lc
            if c < P['LEAST_DL']: sides.append((c, 99.0, np.inf, sgn)); continue
            t = lambda f: float(np.argmax(r >= lc + f * c)) * P['OFF_MM']                      # the first place that light, going out
            sides.append((c, 2 * (t(0.75) - t(0.25)), t(0.5), sgn))
        hi = max(sides, key=lambda v: v[0]); lo = sides[0] if hi[3] > 0 else sides[1]
        dk = mid + lo[3] * np.arange(near, max(near + 1, far))
        dark = img[np.clip(np.round(y[:, dk]).astype(int), 0, h - 1), np.clip(np.round(x[:, dk]).astype(int), 0, w - 1)].reshape(-1, 3)
        dark_rgb = [int(v) for v in reversed(np.median(dark, 0).tolist())]
        if hi[0] < P['LEAST_DL']: return dict(dl=round(hi[0], 1), dl_line=round(lo[0], 1), edge_mm=99.0, fwhm_mm=99.0, dark_rgb=dark_rgb, on_rgb=[int(v) for v in np.median(np.asarray(on), 0)[::-1]], light_rgb=[int(v) for v in np.median(np.asarray(on), 0)[::-1]])
        j = mid + hi[3] * (near + (far - near) // 2); light = img[np.clip(np.round(y[:, j]).astype(int), 0, h - 1), np.clip(np.round(x[:, j]).astype(int), 0, w - 1)]
        cap = lambda v: round(float(min(v, 99.0)), 2)
        return dict(dl=round(hi[0], 1), dl_line=round(lo[0], 1), edge_mm=cap(hi[1]), fwhm_mm=cap(hi[2] + lo[2]), dark_rgb=dark_rgb,
                    on_rgb=[int(v) for v in np.median(np.asarray(on), 0)[::-1]], light_rgb=[int(v) for v in np.median(light, 0)[::-1]])

    out = dict(format='l4b-auto measured 1', params=P, marks={}, washes={}, regions={})
    lists = []
    if a.catalogue:
        cat = json.load(open(a.catalogue)); lists += [cat.get('marks') or [], [d for d in cat.get('drawing') or [] if not d.get('mark')]]
        # the share of each region the original shows as near paper: about as light as the paper and as little coloured
        paper = np.asarray(cat.get('paper', {}).get('lab') or [95, 0, 0], np.float32)
        nearp = ((L >= paper[0] - P['NEAR_PAPER_L']) & (np.hypot(lab[:, :, 1] - paper[1], lab[:, :, 2] - paper[2]) <= P['NEAR_PAPER_C'])).astype(np.uint8)
        for r in cat.get('regions') or []:
            polys = [np.round(np.asarray(q, np.float64) * k).astype(np.int32) for q in [r['polygon'], *(r.get('holes') or [])] if len(q) >= 3]
            if not polys: continue
            x0 = max(0, min(int(q[:, 0].min()) for q in polys)); y0 = max(0, min(int(q[:, 1].min()) for q in polys)); x1 = min(w, max(int(q[:, 0].max()) for q in polys) + 1); y1 = min(h, max(int(q[:, 1].max()) for q in polys) + 1)
            if x1 <= x0 or y1 <= y0: continue
            mask = np.zeros((y1 - y0, x1 - x0), np.uint8); cv2.fillPoly(mask, [q - [x0, y0] for q in polys], 1)   # even-odd: holes are left out
            c = int(mask.sum())
            if c: out['regions'][r['id']] = round(float((nearp[y0:y1, x0:x1] * mask).sum()) / c, 3)
    if a.marks: lists.append(json.load(open(a.marks)).get('marks') or [])
    for marks in lists:
        for m in marks:
            got = measure(m)
            if got: out['marks'][m['id']] = got
    if a.plan:
        offs = np.arange(-P['WASH_REACH_MM'], P['WASH_REACH_MM'] + 1e-6, P['OFF_MM']); side = int(round((P['WASH_REACH_MM'] - P['WASH_SIDE_MM']) / P['OFF_MM']))
        for i, q in enumerate(json.load(open(a.plan))['passes']):
            soft = 0; cnt = 0
            for loop in q.get('outline') or []:
                pp = loop['points']
                if len(pp) < 3: continue
                pts, nrm = resample(pp + [pp[0]], P['WASH_STEP_MM'])
                inside = (pts[:, 0] > 1) & (pts[:, 1] > 1) & (pts[:, 0] < a.width_mm - 1) & (pts[:, 1] < h / k - 1)   # the sheet's own edge is no border
                pts, nrm = pts[inside], nrm[inside]
                if not len(pts): continue
                x, y = profiles(pts, nrm, offs); p = read(L, x, y)
                if len(p) >= 5: p = np.stack([np.median(np.roll(p, d, 0), 0) if False else np.roll(p, d, 0) for d in (-2, -1, 0, 1, 2)]).mean(0)   # along the border, over the grain
                la = np.median(p[:, :side], 1); lb = np.median(p[:, -side:], 1); c = np.abs(lb - la)
                up = np.where((lb >= la)[:, None], p, p[:, ::-1]); lo_ = np.minimum(la, lb)[:, None]; f = (up - lo_) / np.maximum(c, 1e-6)[:, None]
                width = 2 * (np.argmax(f >= 0.75, 1) - np.argmax(f >= 0.25, 1)) * P['OFF_MM']   # from a quarter to three quarters of the step, doubled
                soft += int(((c < P['FAINT_L']) | (width >= P['SOFT_MM'])).sum()); cnt += len(pts)
            if cnt: out['washes'][str(i + 1)] = round(soft / cnt, 3)
    json.dump(out, open(a.out, 'w'))
    print(json.dumps({'marksMeasured': len(out['marks']), 'washesMeasured': len(out['washes']), 'regionsMeasured': len(out['regions'])}))


main()
