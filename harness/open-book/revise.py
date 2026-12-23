"""One source comparison per complete proof. Write a proposed script for the author."""
import argparse
import subprocess
import strength
import structure
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, maximum_filter


def read(path):
    return json.loads(path.read_bytes())


def report(source, proof, sheet):
    """Report regions in sheet coordinates. The author chooses which marks to revise."""
    width, height = sheet["widthMm"], sheet["heightMm"]
    size = (round(width), round(height))

    def fields(image):
        rgb = np.asarray(image.resize(size, Image.Resampling.LANCZOS), dtype=float)
        light = rgb[:, :, 0] * .2126 + rgb[:, :, 1] * .7152 + rgb[:, :, 2] * .0722
        return gaussian_filter(light, 3), np.hypot(*np.gradient(gaussian_filter(light, .8)))

    target, contrast = fields(source)
    dry, drawn = fields(proof)
    # Keep the signed differences separate. Opposing errors can cancel within a form.
    for label, delta in (("too pale", dry-target), ("too dark", target-dry),
                         ("missing contrast", contrast-drawn), ("extra contrast", drawn-contrast)):
        cells = []
        for ys in np.array_split(np.arange(size[1]), 5):
            for xs in np.array_split(np.arange(size[0]), 5):
                magnitude = np.maximum(0, delta[np.ix_(ys, xs)]).mean()
                cells.append((float(magnitude), (int(xs[0]), int(ys[0]), int(xs[-1]+1), int(ys[-1]+1))))
        print(label, " | ".join(f"{box} mm ({v:.2f})" for v, box in sorted(cells, reverse=True)[:3] if v > .01))


def inspect_forms(source, proof, forms, mask, sheet):
    """Find lost dark structure inside supplied forms, allowing slight displacement."""
    width, height = sheet["widthMm"], sheet["heightMm"]
    size = (round(2 * width), round(2 * height))
    labels = np.asarray(mask.resize(size, Image.Resampling.NEAREST))
    if labels.ndim != 2:
        raise ValueError("Expected a single-channel form map")

    def dark(image):
        y = np.asarray(image.convert("L").resize(size, Image.Resampling.LANCZOS), float)
        return np.maximum(0, gaussian_filter(y, 6) - gaussian_filter(y, 1))

    wanted = dark(source)
    present = maximum_filter(dark(proof), size=7)
    issues = []
    for form in forms:
        inside = (labels == form["id"]) & (wanted >= 10)
        if not inside.any():
            continue
        deficit = np.maximum(0, wanted[inside] - present[inside])
        share = float(deficit.sum() / wanted[inside].sum())
        if share > .1:
            issues.append((share, form["name"]))
    return sorted(issues, reverse=True)


def propose(folder, source, sheet, budget, methods):
    draft = read(folder / "script.json")
    plan = read(folder / "plan.json")
    proof = Image.open(folder / "sheet.png").convert("RGB")
    report(source, proof, sheet)
    forms, labels = Path("inputs/forms.json"), Path("inputs/forms-ids.png")
    if forms.is_file() and labels.is_file():
        issues = inspect_forms(source, proof, read(forms), Image.open(labels), sheet)
        for share, name in issues[:8]:
            print(f"Inspect {name} ({share:.0%} local dark contrast missing).")
    print("Compiled strokes", plan["summary"]["strokes"], "of", budget["maxStrokes"])
    raw = np.asarray(source)
    dry = np.asarray(proof)
    shapes = Path("resources/shapes.json")
    if shapes.is_file():
        plan["studyShapes"] = read(shapes)["shapes"]
    for method in methods:
        candidate = {"strength": strength, "structure": structure}[method].revise(draft, raw, dry, plan, budget)
        data = json.dumps(candidate, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        count = int(subprocess.check_output(["node", "-e",
            "console.log(require('node:zlib').gzipSync(JSON.stringify(JSON.parse(require('node:fs').readFileSync(0)))).length)"
        ], input=data))
        if budget.get("maxGzipBytes") and count > budget["maxGzipBytes"]:
            print(method, "exceeds the compressed script limit", count)
            continue
        if draft == candidate:
            print(method, "unchanged")
            continue
        dest = folder / f"{method}.json"
        draft = candidate
        dest.write_bytes(data)
        print(dest, count, "compressed bytes. Check the compiled count with ./unpaint plan.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("look", type=int)
    parser.add_argument("methods", nargs="*")
    args = parser.parse_args()
    if args.methods not in ([], ["strength"], ["structure"], ["strength", "structure"]):
        parser.error("choose strength, structure, or strength followed by structure")
    folder = Path("looks") / str(args.look)
    if not (folder / "script.json").is_file():
        parser.error("use a completed whole-sheet look")
    config = read(Path("open-book/budget.json"))
    propose(folder, Image.open("open-book/original.png").convert("RGB"), config["sheet"], config["budget"], args.methods)
