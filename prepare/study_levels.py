"""The three prepared study levels and their whole-picture detail measurement."""
from pathlib import Path

LEVELS = ('study_1', 'study_2', 'study_3')
MEASURE = 'nonflat-share-400w-5px-sd2'


def flat_share(image, width, height):
    import numpy as np
    from PIL import Image
    from scipy import ndimage
    a = np.asarray(image.convert('L').resize((width, height), Image.Resampling.LANCZOS), dtype=float)
    mean = ndimage.uniform_filter(a, 5)
    variance = ndimage.uniform_filter(a * a, 5) - mean * mean
    return float((variance < 4).mean())


def detail_of(path):
    from PIL import Image
    with Image.open(path) as image:
        return 1 - flat_share(image, 400, max(1, round(400 * image.height / image.width)))


def study_path(input_id, level):
    if level not in LEVELS:
        raise ValueError(f'unknown study level {level!r}')
    return f'studies/{input_id}-{level}.png'


def candidate_path(input_id, level, seed, variant='std'):
    folder = Path('studies/candidates') / str(seed)
    if variant != 'std':
        folder = folder / variant
    return str(folder / Path(study_path(input_id, level)).name)
