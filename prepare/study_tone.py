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


def tone(source, study, share=SIGMA_SHARE):
    """source, study: uint8 RGB arrays of one size -> the toned study, uint8 RGB."""
    a, b = color.rgb2lab(source / 255.0), color.rgb2lab(study / 255.0)
    sigma = max(study.shape[:2]) * share
    out = color.lab2rgb(b + ndimage.gaussian_filter(a - b, (sigma, sigma, 0), mode='nearest'))
    return np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8)


def main(source, study, out):
    t = Image.open(study).convert('RGB')
    s = Image.open(source).convert('RGB').resize(t.size, Image.LANCZOS)
    Image.fromarray(tone(np.asarray(s), np.asarray(t))).save(out)


if __name__ == '__main__':
    if len(sys.argv) != 4: sys.exit(__doc__)
    main(*sys.argv[1:])
