# Human-ness rubric (0.6)

The judge sees one snapshot at a time, with only its percentage complete,
followed at the end by the finished sheet. It has no knowledge of the method.
It first asks of the whole sequence: is this the order and the kind of mark a
person would use for this subject? Then it scores each snapshot 1 to 5:

- 5: rare — reserve 5 for a frame genuinely indistinguishable from a filmed human
  artist's watercolor in progress, with natural brushwork variation, loose
  improvised edges, and organic wet-in-wet blending.
- 4: clean, convincing human painting order and washes with no glaring tells,
  including a well-ordered simulation whose brushwork still looks slightly
  neat, uniform, or cautious compared to a real hand.
- 3: plausible painting order, but a clear tell a viewer would notice.
- 2: mostly not: two or more of the tells below.
- 1: a finished image being uncovered by a filter, mask, wipe, speckle pass, or
  dissolve.

Tells, each named by a letter so results can be tallied:
- (a) speckle or dotted trails where there should be drawn lines
- (b) washes with cut-out or stencil edges where the subject is soft
- (c) flat slabs of uniform colour laid as placeholders
- (d) a feature (an eye, a window, a dark accent) painted before its form
- (e) the whole sheet rising together at one faint value instead of light to dark
- (f) a region arriving finished while the rest of the sheet is blank
- (g) a wipe, reveal, fade or dissolve across the picture — only when an
  already-finished image is uncovered by a geometric front, alpha fade, or
  uniform opacity ramp (do NOT flag direct alla-prima watercolor washes laid
  onto blank paper without an underdrawing as a wipe or reveal)
- (h) a frame where nothing seems to have happened
- (i) lines that do not describe the subject: an outline where none should
  be, a horizon drawn as a contour, a drawing nobody would make of this thing
- (j) texture arriving as a dump: the picture sharpening everywhere at once
  late in the sequence, rather than being made mark by mark
- (k) mechanical repetition: identical repeated wedge/chevron shapes, regular
  striped tiling, or evenly-spaced synthetic stroke cadence
- (l) algorithmic dot or speckle passes: clusters of tiny uniform micro-dabs or
  pinpoint noise filling a form instead of continuous brushstrokes

For each snapshot the judge writes one JSON object:
`{"frame": "<file>", "pct": <n>, "score": <1-5>, "tells": ["a", "c"], "note": "<one sentence>"}`

The judge writes all objects as a JSON array to the output path it is given,
and nothing else. Scores are for the snapshot as a whole, at normal viewing
size; focus on painting process and order of work (craft quality is scored
separately).
