#!/usr/bin/env python3
"""docs/img/cheat-white-ships.webp: Sargent's White Ships four ways, time-synced.

Panels: the target; cheat #1 (hill climbing); cheat #2 (paint by numbers); Auto 0.6's real painting.
The two cheat films come from the 0.5 animation in git history (the script that made them was removed in 0.3.3);
their own progress bars give each frame's progress. Auto 0.6 steps through its own recorded frames
evenly over the same time (near-identical frames skipped), so all four finish together. The last frame is held 3 s.

  python3 scripts/readme/make-cheat-figure.py [--source-rev 348ef576] [--out docs/img/cheat-white-ships.webp]
"""
import argparse, importlib.util, io, subprocess, sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
spec = importlib.util.spec_from_file_location("rel", HERE / "bench06-release.py")
rel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rel)

SID = "white-ships-1488-qs"
SRC_PANELS = [(464, 896), (928, 1360)]   # x ranges of the two cheat pictures in the source animation (y 0-308)
SRC_BAR_Y = 321                          # its progress bars
PW, PH = 432, 308                        # panel picture size (the source's)
FRAME_MS, HOLD_MS = 90, 3000
LABELS = ["Target", "#1 Cheat: hill climbing", "#2 Cheat: paint by numbers", "Fair: Auto 0.6"]


def source_frames(rev):
    """(cheat #1 crop, cheat #2 crop, progress 0-1) per source frame, up to the first frame at 100%."""
    raw = subprocess.run(["git", "show", f"{rev}:docs/img/cheat-white-ships.webp"], cwd=REPO, check=True,
                         capture_output=True).stdout
    im = Image.open(io.BytesIO(raw))
    out = []
    for k in range(im.n_frames):
        im.seek(k)
        f = im.convert("RGB")
        x0, x1 = SRC_PANELS[0]
        p = sum(1 for x in range(x0 + 2, x1 - 2) if sum(f.getpixel((x, SRC_BAR_Y))) > 200) / (x1 - x0 - 4)
        out.append((f.crop((x0, 0, x1, PH)), f.crop((SRC_PANELS[1][0], 0, SRC_PANELS[1][1], PH)), min(1.0, p)))
        if p >= 0.995:
            break
    out[-1] = (out[-1][0], out[-1][1], 1.0)
    return out


def visible_frames(png, min_change=1.5):
    """Auto's recorded frames in order, skipping any that barely differ from the last one kept (mean change under
    `min_change` levels at 192 px). Spaced evenly by frame, so the drawing and first shapes show early and the
    whole-sheet tone wash takes one step."""
    from PIL import ImageChops, ImageStat
    sys.path.insert(0, str(REPO / "bench/scorer"))
    import readings
    d, frames = readings.film(str(png))
    paths = [str(Path(d) / f["src"]) for f in frames]
    small = lambda q: Image.open(q).convert("L").resize((192, 136), Image.BOX)
    kept, last = [paths[0]], small(paths[0])
    for q in paths[1:-1]:
        im = small(q)
        if ImageStat.Stat(ImageChops.difference(im, last)).mean[0] >= min_change:
            kept.append(q)
            last = im
    kept.append(paths[-1])
    return kept


def cover(im):
    w, h = im.size
    if abs(w / h - PW / PH) > 0.01:
        if w / h > PW / PH:
            nw = round(h * PW / PH)
            im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
        else:
            nh = round(w * PH / PW)
            im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
    return im.resize((PW, PH), Image.Resampling.LANCZOS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source-rev", default="348ef576", help="commit holding the source animation")
    ap.add_argument("--out", default=str(REPO / "docs/img/cheat-white-ships.webp"))
    a = ap.parse_args()
    src = source_frames(a.source_rev)
    target = cover(Image.open(next(rel.MAIN / t for s, _, _, t, _ in rel.CORE5 if s == SID)).convert("RGB"))
    auto_png = Path(str(rel.AUTO_DIR).format(subject=SID)) / "plate/painting.png"
    auto_paths = visible_frames(auto_png)
    cache = {}

    def auto_at(p):
        path = auto_paths[min(len(auto_paths) - 1, round(p * (len(auto_paths) - 1)))]
        if path not in cache:
            cache[path] = cover(Image.open(path).convert("RGB"))
        return cache[path]

    pad, gap, band, bar = 4, 8, 24, 5
    W = 2 * pad + 4 * PW + 3 * gap
    H = 2 * pad + PH + bar + 4
    font = rel._font(14, True)
    overlays = []
    for i, lab in enumerate(LABELS):
        ov = Image.new("RGBA", (PW, PH), (0, 0, 0, 0))
        dr = ImageDraw.Draw(ov)
        dr.rectangle([0, 0, PW, band], fill=(24, 20, 16, 165))
        dr.text((8, 4), lab, font=font, fill=(255, 255, 255, 255))
        if i in (0, 3):
            dr.rectangle([0, 0, PW - 1, PH - 1], outline=(200, 164, 110, 255), width=2)
        overlays.append(ov)
    frames = []
    for k, (c1, c2, p) in enumerate(src):
        cv = Image.new("RGB", (W, H), (251, 249, 245))
        dr = ImageDraw.Draw(cv)
        for i, pic in enumerate((target, c1, c2, auto_at(k / (len(src) - 1)))):
            x0 = pad + i * (PW + gap)
            tile = pic.copy()
            tile.paste(overlays[i], (0, 0), overlays[i])
            cv.paste(tile, (x0, pad))
            if i:
                y = pad + PH + 4
                dr.rectangle([x0, y, x0 + PW - 1, y + bar - 1], fill=(225, 220, 212))
                dr.rectangle([x0, y, x0 + round((PW - 1) * (k / (len(src) - 1) if i == 3 else p)), y + bar - 1],
                             fill=(70, 160, 120) if i == 3 else (150, 150, 158))
        frames.append(cv)
    durations = [FRAME_MS] * (len(frames) - 1) + [HOLD_MS]
    frames[0].save(a.out, save_all=True, append_images=frames[1:], duration=durations, loop=0, quality=72, method=6)
    print(f"wrote {a.out}: {len(frames)} frames, {Path(a.out).stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
