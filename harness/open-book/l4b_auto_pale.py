"""The pale first wash of a sheet whose first layer is written from the catalogue: the pale first-level regions joined
into one outline, with the lighter forms in front of them (paper lights, lighter small regions) left as holes.
usage: l4b_auto_pale.py --catalogue catalogue.json --out pale.json --pale-l 68 --grow-mm 1.5 --lighter-l 1.5 --under-paper-l 2
Writes {"washes": [{"id", "lab", "members": [region ids], "polygon": [[x, y] mm], "holes": [...]}]}."""
import argparse, json
import numpy as np, cv2

ap = argparse.ArgumentParser()
ap.add_argument('--catalogue', required=True); ap.add_argument('--out', required=True)
ap.add_argument('--pale-l', type=float, default=68); ap.add_argument('--grow-mm', type=float, default=1.5)
ap.add_argument('--lighter-l', type=float, default=1.5); ap.add_argument('--under-paper-l', type=float, default=2)
ap.add_argument('--least-mm2', type=float, default=400); ap.add_argument('--hole-least-mm2', type=float, default=6)
a = ap.parse_args()
c = json.load(open(a.catalogue)); K = 2.0   # cells per mm
W, H = int(round(c['sheet']['width_mm'] * K)), int(round(c['sheet']['height_mm'] * K))
paperL = (c.get('paper') or {}).get('lab', [95])[0]

def mask_of(r):
    m = np.zeros((H, W), np.uint8)
    cv2.fillPoly(m, [np.round(np.array(r['polygon']) * K).astype(np.int32)], 1)
    for h in r.get('holes') or []:
        if len(h) >= 3: cv2.fillPoly(m, [np.round(np.array(h) * K).astype(np.int32)], 0)
    return m

first = [r for r in c['regions'] if r['level'] == 1 and r['mean_lab'][0] >= a.pale_l]
out = []
if first:
    each = {r['id']: mask_of(r) for r in first}
    u = np.zeros((H, W), np.uint8)
    for m in each.values(): u |= m
    g = max(1, int(round(a.grow_mm * K)))
    u = cv2.morphologyEx(u, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (4 * g + 1, 4 * g + 1)))
    u = cv2.dilate(u, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * g + 1, 2 * g + 1)))
    e = 3 * g   # a wash this near the sheet's edge runs off it
    u[:e, :] |= u[e:e + 1, :]; u[-e:, :] |= u[-e - 1:-e, :]; u[:, :e] |= u[:, e:e + 1]; u[:, -e:] |= u[:, -e - 1:-e]
    n, lab = cv2.connectedComponents(u)
    for i in range(1, n):
        part = (lab == i).astype(np.uint8)
        if part.sum() / K / K < a.least_mm2: continue
        mine = [r for r in first if (each[r['id']] & part).sum() > 0.5 * each[r['id']].sum()]
        if not mine: continue
        area = sum(r['area_mm2'] for r in mine)
        big = [r for r in mine if r['area_mm2'] >= 0.1 * area] or mine
        top = max(big, key=lambda r: r['mean_lab'][0])
        colour = [min(top['mean_lab'][0], paperL - a.under_paper_l), top['mean_lab'][1], top['mean_lab'][2]]
        ids = {r['id'] for r in mine}; parent = {r['id']: r.get('parent') for r in c['regions']}
        def root(i):
            while parent.get(i): i = parent[i]
            return i
        # lighter forms in front stay out of the wash: paper lights, and regions lighter than the wash itself
        for r in c['regions']:
            if r['level'] > 1 and root(r['id']) in ids and r['mean_lab'][0] >= colour[0] + a.lighter_l and r['area_mm2'] >= a.hole_least_mm2: part &= 1 - mask_of(r)
        for r in c.get('reserves') or []:
            if (r.get('kind') or 'paper') == 'paper' and len(r.get('polygon') or []) >= 3 and (r.get('mean_lab') or [100])[0] >= colour[0] + a.lighter_l and r.get('area_mm2', 0) >= a.hole_least_mm2: part &= 1 - mask_of(r)
        cs, hier = cv2.findContours(part, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        poly = lambda q: [[round(float(x) / K, 2), round(float(y) / K, 2)] for x, y in cv2.approxPolyDP(q, 0.3 * K, True)[:, 0, :]]
        for j, q in enumerate(cs):
            if hier[0][j][3] != -1 or cv2.contourArea(q) / K / K < a.least_mm2: continue
            holes = [poly(cs[h]) for h in range(len(cs)) if hier[0][h][3] == j and cv2.contourArea(cs[h]) / K / K >= a.hole_least_mm2]
            out.append({'id': f'pale{len(out) + 1}', 'lab': [round(v, 2) for v in colour], 'members': sorted(ids), 'area_mm2': round(cv2.contourArea(q) / K / K), 'polygon': poly(q), 'holes': [h for h in holes if len(h) >= 3]})
json.dump({'washes': out}, open(a.out, 'w'))
print(json.dumps({'paleWashes': len(out), 'areaMm2': sum(w['area_mm2'] for w in out), 'holes': sum(len(w['holes']) for w in out)}))
