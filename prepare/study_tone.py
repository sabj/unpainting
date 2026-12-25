#!/usr/bin/env python3
"""study_tone.py SOURCE STUDY OUT: give a study the source's broad tone and keep the study's own shapes and edges.

The flat-wash prompts (s3, s1, s4: the 0.6.0 studies) keep a picture's forms but leave lights as bare white paper and
paint the masses pale; the tone-faithful prompts (study_1..3) keep its tone and lose forms. This adds to the study the
difference between source and study in CIELAB, blurred at SIGMA_SHARE of the long side, so every region a few
centimetres across takes the source's value and colour while marks smaller than that stay as the study drew them.
"""
import sys
import numpy as np
from PIL import Image
from scipy import ndimage
from skimage import color

SIGMA_SHARE = 1 / 32   # of the long side: 0.6.0's Turner sky (bare paper) takes the buff of the source, an eye keeps its edge
EDGE_L = 10            # an outermost line this far in L* from the one beside it is a flaw of the scan


def without_edge(source):
    """The source without a scan's stray outer line: one black pixel on the right and bottom of Morisot, Guardi and
    Cezanne, a grey one round Tiepolo. The blur repeats the outermost pixels past the edge, so that line darkened a band a
    tenth of the sheet wide. Where a scan has one, every outermost line is taken from the line beside it."""
    L = color.rgb2lab(source / 255.0)[..., 0]
    pairs = [(L[0], L[1]), (L[-1], L[-2]), (L[:, 0], L[:, 1]), (L[:, -1], L[:, -2])]
    if max(abs(a.mean() - b.mean()) for a, b in pairs) <= EDGE_L:
        return source
    return np.pad(source[1:-1, 1:-1], ((1, 1), (1, 1), (0, 0)), mode='edge')


def tone(source, study, share=SIGMA_SHARE):
    """source, study: uint8 RGB arrays of one size -> the toned study, uint8 RGB."""
    a, b = color.rgb2lab(source / 255.0), color.rgb2lab(study / 255.0)
    sigma = max(study.shape[:2]) * share
    out = color.lab2rgb(b + ndimage.gaussian_filter(a - b, (sigma, sigma, 0), mode='nearest'))
    return np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)


def toned(source, study):
    """The study file with the source file's broad tone, uint8 RGB at the study's size."""
    t = Image.open(study).convert('RGB')
    s = Image.fromarray(without_edge(np.asarray(Image.open(source).convert('RGB')))).resize(t.size, Image.LANCZOS)
    return tone(np.asarray(s), np.asarray(t))


def main(source, study, out):
    Image.fromarray(toned(source, study)).save(out)


if __name__ == '__main__':
    if len(sys.argv) != 4: sys.exit(__doc__)
    main(*sys.argv[1:])
