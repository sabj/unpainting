// The drawing styles of a prepared drawing. The same strokes are laid in up to three treatments, each its own pinned stem:
//   "as drawn":     the default. The drawing weighed to what the picture's SOURCE draws (line-decision.mjs): nothing where the
//                   source shows no line, else the longest, darkest strokes up to the source's line density and contrast, in
//                   graphite for a dry line or in the ink the source's line colour names for a pen line.
//   "pen and wash": the registry's own drawing, restated at its full fitted darkness: ink where the contour rule inks or the
//                   source under the stroke is near-black, every other stroke pencil, fills at half.
//   "etched":       an ink drawing only: every stroke ink at its fitted darkness, fills at half: an etching or illustration look.
// An author can name any style the subject has pinned (harness/drawing-overlay.json); a script that names its own
// medium or lines keeps its own choice.
export const DRAWING_STYLES = Object.freeze(['as drawn', 'pen and wash', 'etched']);
export const DEFAULT_DRAWING_STYLE = 'pen and wash';   // the registry's own drawing: the style of a subject with no source-line record
export const AS_DRAWN = 'as drawn';

/** The style a subject draws in unless told otherwise: "as drawn" when its source's line has been measured, else the registry's own. */
export const defaultDrawingStyle = styles => (styles?.[AS_DRAWN] ? AS_DRAWN : DEFAULT_DRAWING_STYLE);
