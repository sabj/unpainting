"""study_pre.py: simplify a source before the edit model sees it, so a study's level of detail is set by its input.

The Qwen edit model given the full source keeps almost all of its texture whatever the prompt says (0.6.1 pass 2:
study_3 kept 86-102% of the source's fine detail, study_2 sat next to it). Given a source whose grain and small marks
are already gone, it paints that simplified picture as clean brushwork. A job's "pre" is a list of steps, applied in order:

  ["down", N]       Lanczos down to N px on the long side (detail finer than long/N px is gone), back up with bicubic
  ["kuwahara", R]   smooth Kuwahara filter of radius R px at the working size: flat, edge-keeping masses
  ["blur", S]       Gaussian blur, sigma S px
  ["meanshift", SP, SR]  OpenCV mean-shift filter (spatial radius SP px, colour radius SR) at the working size: each
                    passage flattened to the colour of its mode, so texture and small shapes merge into irregular
                    masses that follow the picture's own shapes (a painter's masses, not a filter's cells)

A recipe (RECIPES) is a prompt and its pre steps; study_model(_cloud).py take a recipe name wherever they take a prompt
name. Measured on 9 subjects x 2 seeds (work/061-studies/README.md, third pass): the study_3 prompt on the full source
keeps 70-93% of its detail, on a source blurred at sigma 1.5 or brought down to 512 px 74-88%; the middle prompt on a
source blurred at sigma 2 keeps 56-84%, at sigma 4 53-73%. A Kuwahara input (any radius) was copied by the model as a
pebble mosaic, and a blurrier input (sigma 6, 192 px) as blur or stair-steps, so none of those is a recipe. The middle
prompt keeps a blurred input's blur (an out-of-focus look, not a painting), so the glaze prompt (study_glaze: "a painting,
not a blurred or out-of-focus photograph") is offered first; its studies keep 60-85% of the detail.

Usage: study_pre.py SOURCE OUT.png W H STEPS_JSON     (writes the simplified input at W x H)
"""
import json
import sys


def kuwahara(im, r, q=8.0):
    """A smooth generalised Kuwahara filter: 8 Gaussian windows (sigma r/3) set r/2 px away from the pixel in 8
    directions, each pixel the windows' mean colours weighted by 1/(window luminance variance)^q, so a pixel takes the
    flattest side of any edge. Round windows and soft weights, so no axis-aligned box steps (a box Kuwahara's stair-steps
    would be copied by the model, and study_check's blocky rejects them)."""
    import numpy as np
    from scipy import ndimage
    a = np.asarray(im, np.float32) / 255
    L = a @ np.array([0.299, 0.587, 0.114], np.float32)
    sig = max(r / 3, 0.8)
    mean = np.stack([ndimage.gaussian_filter(a[..., c], sig, mode='reflect') for c in range(3)], -1)
    mL = ndimage.gaussian_filter(L, sig, mode='reflect')
    var = np.maximum(ndimage.gaussian_filter(L * L, sig, mode='reflect') - mL * mL, 0)
    num = np.zeros_like(a); den = np.zeros_like(L)
    for t in np.arange(8) * np.pi / 4:
        sh = (r / 2 * np.sin(t), r / 2 * np.cos(t))
        v = ndimage.shift(var, sh, order=1, mode='nearest')
        m = np.stack([ndimage.shift(mean[..., c], sh, order=1, mode='nearest') for c in range(3)], -1)
        w = 1.0 / (1e-4 + v * 255) ** (q / 2)
        num += m * w[..., None]; den += w
    from PIL import Image
    return Image.fromarray(np.clip(num / den[..., None] * 255 + 0.5, 0, 255).astype(np.uint8))


RECIPES = {   # name: (prompt, pre steps)
    'study_2_b4': ('study_2', [['blur', 4]]),   # the soft block-in on a blurred source: a broader block-in
    'study_3_ms8': ('study_3', [['meanshift', 8, 14], ['blur', 1]]),
    'study_3_ms12': ('study_3', [['meanshift', 12, 20], ['blur', 1]]),
    'study_3_d512': ('study_3', [['down', 512]]),
    'study_3_b15': ('study_3', [['blur', 1.5]]),
    'study_middle_ms12': ('study_middle', [['meanshift', 12, 20], ['blur', 1]]),     # pass 4: the fine study
    'study_middle_ms16': ('study_middle', [['meanshift', 16, 24], ['blur', 1]]),
    'study_middle_ms20b': ('study_middle', [['meanshift', 20, 28], ['blur', 1]]),
    'study_middle_ms20': ('study_middle', [['meanshift', 20, 28], ['blur', 1.5]]),
    'study_middle_ms30': ('study_middle', [['meanshift', 30, 36], ['blur', 1.5]]),
    'study_middle_ms40': ('study_middle', [['meanshift', 40, 44], ['blur', 2]]),     # pass 4: the middle
    'study_middle_ms50': ('study_middle', [['meanshift', 50, 50], ['blur', 2]]),
    'study_middle_ms70': ('study_middle', [['meanshift', 70, 60], ['blur', 2.5]]),
    'study_middle_ms90': ('study_middle', [['meanshift', 90, 70], ['blur', 3]]),
    'study_glaze_ms20': ('study_glaze', [['meanshift', 20, 28], ['blur', 1.5]]),
    'study_glaze_ms30': ('study_glaze', [['meanshift', 30, 36], ['blur', 1.5]]),
    'study_glaze_b2': ('study_glaze', [['blur', 2]]),
    'study_glaze_b3': ('study_glaze', [['blur', 3]]),
    'study_middle_b2': ('study_middle', [['blur', 2]]),
    'study_middle_b4': ('study_middle', [['blur', 4]]),
    'study_middle_d256': ('study_middle', [['down', 256]]),
}


def simplify(im, W, H, steps):
    """im (PIL RGB, any size) -> the model's input at W x H after the pre steps."""
    import numpy as np
    from PIL import Image, ImageFilter
    im = im.convert('RGB').resize((W, H), Image.LANCZOS)
    for step in steps or []:
        op, v = step[0], step[1]
        if op == 'down':
            k = v / max(W, H)
            im = im.resize((max(1, round(W * k)), max(1, round(H * k))), Image.LANCZOS).resize((W, H), Image.BICUBIC)
        elif op == 'kuwahara':
            im = kuwahara(im, int(v))
        elif op == 'meanshift':
            import cv2
            a = cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)
            im = Image.fromarray(cv2.cvtColor(cv2.pyrMeanShiftFiltering(a, v, step[2], maxLevel=1), cv2.COLOR_BGR2RGB))
        elif op == 'blur':
            im = im.filter(ImageFilter.GaussianBlur(v))
        else:
            raise ValueError(f'unknown pre step {op}')
    return im


if __name__ == '__main__':
    a = sys.argv[1:]
    if len(a) != 5:
        sys.exit(__doc__)
    from PIL import Image
    simplify(Image.open(a[0]), int(a[2]), int(a[3]), json.loads(a[4])).save(a[1])
