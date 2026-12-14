#!/usr/bin/env python3
"""Attach intake line measurements without changing paths, order or medium.

measure-drawing-weight.py VECTORS SOURCE writes the measured document to stdout.
The existing medium classifier's line evidence, search and width rules apply.
"""
import importlib.util
import json
import pathlib
import sys
import numpy as np

spec = importlib.util.spec_from_file_location('medium', pathlib.Path(__file__).with_name('tag-medium.py'))
medium = importlib.util.module_from_spec(spec)
spec.loader.exec_module(medium)
doc = json.load(open(sys.argv[1]))
near, _, _, size = medium.source_maps(sys.argv[2], float(doc['sheetMm']))
height, width = near.shape
sw, sh = float(doc['sheetMm']), float(doc.get('heightMm') or sw * height / width)
measured = 0
for stroke in doc['strokes']:
    points = np.asarray(stroke.get('path') or [], np.float64)
    if stroke.get('fill') or len(points) < 2:
        continue
    lengths = np.hypot(*np.diff(points, axis=0).T)
    distance = np.concatenate([[0], np.cumsum(lengths)])
    if distance[-1] <= 0:
        continue
    samples = np.linspace(0, distance[-1], max(2, int(distance[-1] / sw * width) + 1))
    x = np.interp(samples, distance, points[:, 0])
    y = np.interp(samples, distance, points[:, 1])
    xs = np.clip((x / sw * width).astype(int), 0, width - 1)
    ys = np.clip((y / sh * height).astype(int), 0, height - 1)
    if float(near[ys, xs].mean()) >= medium.RUN and medium.SRC.get('idx') is not None:
        stroke['sourceLine'] = medium.source_line(ys, xs)
        measured += 1
doc['weightMeasurement'] = {'measured': measured, 'from': 'intake line evidence; paths and medium retained'}
json.dump(doc, sys.stdout)
