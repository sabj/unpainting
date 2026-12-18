"""L4B Auto: three studies smoothed from the original, for Auto's wash planner.

    <python> l4b_auto_studies.py --original IMAGE --width-mm N --out DIR

flat_2.png and flat_3.png (flat_1.png too, unused by default) at the original's pixel size: the original with its grain and small marks taken out
at three scales (broad shapes, middle, fine), edges kept where the original has them and soft where it is soft. The
planner reads graded washes, wet charges and soft or hard joins from them, which flat-filled regions cannot give it.
One fixed parameter set in millimetres of sheet; nothing is keyed to a subject.
"""
import argparse, os
import cv2

WORK_PX_PER_MM = 4.0
# (median mm, mean-shift reach mm, mean-shift colour range): broad, middle, fine
LEVELS = [(1.6, 7.0, 30), (1.0, 3.5, 20), (0.5, 1.8, 12)]
SOFTEN_MM = 0.25
# the fine study carries the original's colour a little stronger: read as faithfully as the original is, a quiet sheet
# trips the painter's two-paint mode and loses its second and third hues
FINE_CHROMA = 1.4

ap = argparse.ArgumentParser()
ap.add_argument('--original', required=True); ap.add_argument('--width-mm', type=float, required=True); ap.add_argument('--out', required=True)
a = ap.parse_args()
im = cv2.imread(a.original); H, W = im.shape[:2]
k = WORK_PX_PER_MM * a.width_mm / W
small = cv2.resize(im, (round(W * k), round(H * k)), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
px = lambda mm: max(1, int(round(mm * WORK_PX_PER_MM)))
os.makedirs(a.out, exist_ok=True)
for i, (med, reach, colour) in enumerate(LEVELS, 1):
    s = cv2.medianBlur(small, px(med) | 1)
    s = cv2.pyrMeanShiftFiltering(s, px(reach), colour, maxLevel=2)
    s = cv2.GaussianBlur(s, (0, 0), px(SOFTEN_MM))
    if i == 3:
        lab = cv2.cvtColor(s, cv2.COLOR_BGR2LAB).astype('float32'); lab[:, :, 1:] = 128 + (lab[:, :, 1:] - 128) * FINE_CHROMA
        s = cv2.cvtColor(lab.clip(0, 255).astype('uint8'), cv2.COLOR_LAB2BGR)
    cv2.imwrite(os.path.join(a.out, f'flat_{i}.png'), cv2.resize(s, (W, H), interpolation=cv2.INTER_CUBIC))
