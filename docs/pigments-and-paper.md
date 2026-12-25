# Pigments and paper

## Colour and glazes

Each paint has two numbers per red, green and blue: K, the light it absorbs, and S, the light it scatters back (Kubelka-Munk, as in Curtis et al. 1997). Paints mixed in one wash average their K and S. A dried wash becomes its own layer, and layers stack over the paper oldest first. So blue glazed over dry yellow looks different from the same two stirred together. `src/physics/km.mjs`

![Three dried glazes of hansa yellow, cerulean blue and quinacridone rose](img/glazes.webp)

Try it: `node src/painter/run-plan.mjs examples/plans/glazes.json --out work/glazes` ([plan](../examples/plans/glazes.json)).

## The box

16 paints, in `src/palette/box.mjs`. Eleven use measured colours from handprint.com: French ultramarine, phthalo blue, cerulean, phthalo green, hansa yellow, cadmium yellow, yellow ochre, burnt sienna, burnt umber, quinacridone rose, cadmium red. Raw sienna is estimated. Lamp black absorbs evenly. Sap green, Payne's grey and sepia are mixed from the others.

On the sheet each paint follows its published granulation, staining and flocculation (`src/physics/pigment-physical.mjs`, with sources). Paints are picked for a picture with one fixed set of constants, so the physics can't change which paints get picked.

| Paint | Granulates | Stains | Flocculates |
|---|---|---|---|
| ultramarine, cerulean | heavily | no | yes |
| yellow ochre, raw and burnt sienna | moderately | no | slightly |
| burnt umber | slightly | no | no |
| phthalo blue and green, hansa yellow, quinacridone rose | no | yes | no |
| cadmium yellow and red, lamp black | no | no | no |

## Paper

`src/physics/paper.mjs` builds cold-press paper: a height map of fibres and tooth from one measured relief (`src/physics/paper-relief.mjs`). It's the same paper at any cell size. Its grain is set so that a flat wash mottles as flat washes do in seven scanned watercolours (`src/physics/grain-field.mjs`). Pigment settles through the water at its Stokes speed, faster into the hollows (`src/physics/settling.mjs`). That's why ultramarine and the earths granulate and the staining paints dry smooth.

## Water and drying

Each cell of `src/physics/sheet.mjs` tracks water on the surface, water in the pores, floating pigment, settled pigment, and pigment soaked into the pores.

Water evaporates faster at a wash's edge. Water flows out to replace it and carries pigment along, so edges dry darker. Damp pores can rewet the surface next to standing water, which makes backruns (the cauliflower shapes). When the sheet dries, the settled pigment becomes a new layer. New water lifts a little of it back, staining paints least.

![The same two strokes, dried in between and flooded](img/drying.webp)

Same blue and sienna strokes both times. Dried in between, the sienna band stays about as wide as the brush. Flooded, it spreads and dries paler (`examples/plans/drying-dry-between.json`, `examples/plans/drying-too-wet.json`).

`src/planner/washes/wetdry.mjs` measures the surface water and how full the pores are, and the painter waits until the paper is dry enough to glaze or wet enough to blend.
