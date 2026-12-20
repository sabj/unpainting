"""L4B Auto, correction round: the forms of the original still missing from a proof, as marks.

    <python> l4b_auto_residual.py --proof painting.png --original source.jpg --width-mm N --out missing.json

Where the proof is lighter than the original in a shape narrow enough for a kit brush, the shape is skeletonised and
written as a ridge or spot in the catalogue's mark schema (mm, origin top left): path or center, width, the
original's colour there, and how much too light the proof is (err_l). Shapes wider than MOST_WIDTH_MM are left to
the wash strengths. One fixed parameter set; nothing is keyed to a subject.
"""
import argparse, json, math
import numpy as np, cv2
from skimage import morphology

P = dict(SMOOTH_MM=0.3, LEAST_ERR_L=8.0, GRAIN_K=2.2, GRAIN_SIGMA_MM=5.0, LEAST_AREA_MM2=0.5, MOST_WIDTH_MM=8.0, LEAST_WIDTH_MM=0.3, SIMPLIFY_MM=0.15, SPOT_LEAST_ERR_L=25.0, SPOT_LEAST_WIDTH_MM=1.0, RIDGE_LEAST_LEN_MM=4.0)


def trace(skel):
    ys, xs = np.nonzero(skel)
    pts = set(zip(ys.tolist(), xs.tolist()))
    nb = lambda p: [(p[0] + dy, p[1] + dx) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dy or dx) and (p[0] + dy, p[1] + dx) in pts]
    deg = {p: len(nb(p)) for p in pts}
    used = set(); paths = []

    def walk(p, q):
        path = [p, q]; used.add((p, q)); used.add((q, p))
        while deg[q] == 2:
            n2 = [r for r in nb(q) if r != path[-2]]
            if not n2: break
            r = n2[0]
            if (q, r) in used: break
            used.add((q, r)); used.add((r, q)); path.append(r); q = r
        return path
    for p in [p for p in pts if deg[p] == 1] + [p for p in pts if deg[p] > 2]:
        for q in nb(p):
            if (p, q) not in used: paths.append(walk(p, q))
    seen = set(pp for path in paths for pp in path)
    for p in pts:
        if p not in seen and deg[p] == 2:
            path = walk(p, nb(p)[0]); paths.append(path); seen.update(path)
    for p in pts:
        if deg[p] == 0: paths.append([p, p])
    return paths


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--proof', required=True); ap.add_argument('--original', required=True)
    ap.add_argument('--width-mm', type=float, required=True); ap.add_argument('--out', required=True)
    a = ap.parse_args()
    proof = cv2.imread(a.proof); h, w = proof.shape[:2]
    orig = cv2.resize(cv2.imread(a.original), (w, h), interpolation=cv2.INTER_AREA)
    mm = a.width_mm / w; px = lambda v: v / mm
    L = lambda im: cv2.cvtColor(im, cv2.COLOR_BGR2LAB)[:, :, 0].astype(np.float32) * (100 / 255.0)
    s = max(0.7, px(P['SMOOTH_MM']))
    err = cv2.GaussianBlur(L(proof), (0, 0), s) - cv2.GaussianBlur(L(orig), (0, 0), s)   # > 0: the proof is too light
    # what a wash-strength change will take care of is the error at wash scale: take it out, keep what stands above it
    r = max(2, round(px(P['MOST_WIDTH_MM'] / 2)))
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    fine = err - cv2.morphologyEx(err, cv2.MORPH_OPEN, k)
    grain = cv2.GaussianBlur(np.abs(fine), (0, 0), px(P['GRAIN_SIGMA_MM']))
    mask = fine > np.maximum(P['LEAST_ERR_L'], P['GRAIN_K'] * grain)
    mask = morphology.remove_small_objects(mask, max_size=max(4, int(P['LEAST_AREA_MM2'] / (mm * mm))))
    dist = cv2.distanceTransform(mask.astype(np.uint8), cv2.DIST_L2, 3)
    osm = cv2.GaussianBlur(orig, (0, 0), s).astype(np.float32); psm = cv2.GaussianBlur(proof, (0, 0), s).astype(np.float32)
    marks = []
    paths = trace(morphology.skeletonize(mask))
    # a short piece at a junction of a longer shape is part of that shape, not a spot of its own
    _, comp = cv2.connectedComponents(mask.astype(np.uint8), connectivity=8)
    whole = {}
    for path in paths:
        pa = np.array(path); c = int(comp[pa[0, 0], pa[0, 1]])
        whole[c] = whole.get(c, 0.0) + float(np.hypot(np.diff(pa[:, 0]), np.diff(pa[:, 1])).sum()) * mm
    for path in paths:
        pa = np.array(path)
        width = max(P['LEAST_WIDTH_MM'], 2 * float(np.median(dist[pa[:, 0], pa[:, 1]])) * mm)
        length = float(np.hypot(np.diff(pa[:, 0]), np.diff(pa[:, 1])).sum()) * mm
        e = float(np.median(fine[pa[:, 0], pa[:, 1]])); full = float(np.median(err[pa[:, 0], pa[:, 1]]))
        spot = length < max(1.5 * width, 1.2)
        if not spot and length < P['RIDGE_LEAST_LEN_MM']: continue
        if spot and (e < P['SPOT_LEAST_ERR_L'] or width < P['SPOT_LEAST_WIDTH_MM'] or whole[int(comp[pa[0, 0], pa[0, 1]])] > 2 * max(1.5 * width, 1.2)): continue
        c = np.median(osm[pa[:, 0], pa[:, 1]], 0); under = np.median(psm[pa[:, 0], pa[:, 1]], 0)
        m = dict(kind='spot' if spot else 'ridge', polarity='dark', width_mm=round(width, 2), length_mm=round(length, 2), rgb=[int(v) for v in c[::-1]],
                 surround_rgb=[int(v) for v in under[::-1]], contrast_de=round(e, 1), err_l=round(max(e, full), 1), found_in='proof', _s=e * math.sqrt(max(length, width) * width))
        if spot: m['center'] = [round(float(pa[:, 1].mean()) * mm, 2), round(float(pa[:, 0].mean()) * mm, 2)]
        else:
            sp = cv2.approxPolyDP(pa[:, ::-1].astype(np.float32).reshape(-1, 1, 2), max(0.6, px(P['SIMPLIFY_MM'])), False).reshape(-1, 2)
            if len(sp) < 2: continue
            m['path'] = [[round(float(x) * mm, 2), round(float(y) * mm, 2)] for x, y in sp]
        marks.append(m)
    marks.sort(key=lambda m: -m['_s'])
    for i, m in enumerate(marks): m['id'] = f'x{i + 1}'; m['salience'] = round(1 - math.exp(-m.pop('_s') / 60.0), 4)
    json.dump({'format': 'l4b-auto missing 1', 'params': P, 'sheet': {'width_mm': a.width_mm, 'cells': [w, h]}, 'marks': marks}, open(a.out, 'w'))
    print(json.dumps({'missing': len(marks), 'ridges': sum(m['kind'] == 'ridge' for m in marks), 'lengthMm': round(sum(m['length_mm'] for m in marks))}))


main()
