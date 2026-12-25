// The brief every level's model receives (BRIEF.md): one text for L1 to L4 (the painting tips, a level input, one labelled block
// in it), identical but for one marked level block
// (what the level hands over, each picture labelled with its size and scale, and how the level answers) and the level's
// data at the end. The brief is versioned (BRIEF_VERSION) and its template's and the sent text's hashes go into the
// run record (record.author.brief). Pure but for reading BRIEF.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { seenAsk } from './seen.mjs';
import { sheetScaleNotes } from './real-size.mjs';

export const BRIEF_VERSION = 'brief 13';
/** The open-book side track's own version (L4b alone): the L1 to L4 brief with its eyes-only rule replaced and the L4b level block. */
export const L4B_BRIEF_VERSION = 'brief 13 L4b 5';
export const BRIEF_FILE = path.join(path.dirname(new URL(import.meta.url).pathname), 'BRIEF.md');
/** The marks round the level block and the level data: everything outside them is the same text at every level. */
export const LEVEL_START = '<!-- LEVEL BLOCK -->', LEVEL_END = '<!-- END LEVEL BLOCK -->';
/** Brushes of the kit that lay no wash, and the paint not offered (as author.mjs). */
const NOT_WASH = new Set(['pen', 'dry']), NOT_OFFERED = new Set(['lampblack']);

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const fill = (text, v) => Object.entries(v).reduce((t, [k, x]) => t.replaceAll(k, () => String(x)), text);

/** One picture's label line: `name`, LABEL: what. Its size in pixels and its scale (px per sheet mm), when known. */
export function pictureLine(p, i = null) {
  const size = p.px ? ` ${p.px[0]} x ${p.px[1]} px, ${p.pxPerMm} px per mm.` : '';
  return `${i != null ? `${i + 1}. ` : '- '}\`${p.name}\`, ${p.label}: ${p.what}${size}`;
}

/** What a picture handed to a model is, by its file name (rounds' .jpg or a session's .png): [LABEL, what]. */
export function pictureOf(name, { medium, studies, tiles = null }) {
  const stem = name.split('/').pop().replace(/\.(jpg|png)$/, ''), st = /^study_(\d)$/.exec(stem);
  if (st) return [`STUDY ${st[1]}`, `${studies[st[1] - 1]?.role ?? 'study'} (the studies run coarse to fine).`];
  const tile = /^source-tile-(\d+)$/.exec(stem);
  if (tile) {
    const info = tiles?.[stem];
    const box = info?.boxMm ? ` covering x ${info.boxMm[0]}–${info.boxMm[2]}, y ${info.boxMm[1]}–${info.boxMm[3]} mm` : '';
    return [`SUBJECT TILE ${tile[1]}${info?.total ? `/${info.total}` : ''}`, `native-resolution source tile${box} on the sheet millimetre grid (never upscaled).`];
  }
  const optMedium = /^ink\b|^pen\b/i.test(String(medium ?? '')) ? 'pen' : 'pencil';
  return ({
    source: ['SUBJECT', 'the picture to paint.'],
    drawing: ['DRAWING', `the optional prepared ${medium} drawing (OFF by default — the sheet starts blank unless you set \`"medium": "${optMedium}"\` or select prepared lines in \`"lines"\`; it remains available as a structural reference for wash boundaries and brushwork even when not inked visibly).`],
    forms: ['NAMED FORMS', 'each named form of the subject as one flat colour.'],
    'traced-shapes': ['TRACED SHAPES', 'study 1\'s flat shapes traced into outlines, each in its colour, the larger ones numbered. A passage may name them by number (`shapes`, `reserve`, `along`). A traced edge may cut across a form or miss one.'],
    'auto-painting': ['AUTO\'S PAINTING', 'the finished painting of this subject by Auto, this project\'s automatic painter, as it dried at full size.'],
    'your-previous-painting': ['YOUR PREVIOUS PAINTING', 'your own finished painting of this subject from an earlier try, as it dried at full size.'],
  })[stem] ?? [stem.toUpperCase(), ''];
}

/** The rounds levels' way of answering (L1 to L3 and the replay level). `forms`: the level names forms (a region look may name one). */
function roundsAnswer({ forms }) {
  return `### How you answer: fixed rounds

There is no shell, no tool and no file: you see the attached pictures and you write. The author clock
runs while the model command is producing a reply.

1. First answer: the whole script, one JSON object (\`medium\`, \`ink\` and \`lines\` may stand beside it in the same
   object), or a free source zoom \`{"see": [x0, y0, x1, y1]}\`${forms ? ' (or `{"see": "FORM NAME"}`)' : ''} to inspect any part of the source at native pixels first.
2. Each whole or stage look sends back your own sheet as it dried, on the millimetre grid, and your script in numbers.
   Each region look sends back the native source crop (left) beside your own sheet as it dried (right) at the exact
   same sheet-mm bounds on the millimetre grid, plus your dried sheet's own numbers and your script in numbers. No score
   or measurement against the subject or a study ever comes back.
3. After each look (or before your first script), one JSON object:
   - \`{"see": [x0, y0, x1, y1]}\`${forms ? ' or `{"see": "FORM NAME"}`' : ''}: a free native-resolution source zoom for
     that sheet-mm box with the millimetre grid (0 look units, up to 12 per try, image only — no measurements).
   - \`{"edits": [...], "look": LOOK}\`: change the script and look again. LOOK is \`"whole"\`, \`{"until": n}\` (stopped
     after stage n), \`{"region": [x0, y0, x1, y1]}\` (the passages touching that mm box, painted at native size and returned as a zoomed millimetre crop beside the native source crop, priced by the box's share of the sheet area)${forms ? ' or `{"region": "FORM NAME"}`' : ''}.
   - \`{"edits": [...], "done": true}\` or \`{"done": true}\`: the script as it then stands is painted at full size
     and filmed; that is your painting. Early completion requires a native detail crop of the current script and
     final stage to have reached you. Otherwise a paid crop comes back first; inspect it and answer again.
   - A whole script (an object with \`"passages"\`) in place of \`"edits"\`.
4. A reply that cannot be read or compiled is returned once, free, with the reason. A second in a row ends the
   changes (with no script yet, it ends the try). Each message says the look units left and names the script by a
   short hash.

Edits, applied in order to the present script:

- \`{"op": "set", "id": "p03", "path": "paint.dilution", "value": "pale"}\`: one field of a passage, by dotted path;
  \`null\` removes it. \`"ids": ["p03", "p04"]\` (or \`"*"\`) sets it in several passages.
- \`{"op": "set", "path": "palette", "value": [...]}\`: a field of the script itself (no \`id\`).
- \`{"op": "add", "passage": {...}, "after": "p03"}\`: a new passage, \`after\` or \`before\` one; at the end when neither.
- \`{"op": "remove", "id": "p07"}\`, \`{"op": "replace", "id": "p05", "passage": {...}}\`,
  \`{"op": "move", "id": "p09", "before": "p04"}\` (or \`"after"\`).
- \`{"op": "drawing", "medium": "pen", "ink": "waterproof", "lines": {...}}\`: the drawing beside the script.`;
}

/** The open session's way of answering (L4, or L4b open-book). `v` {steps, reverts, wallMinutes, showCost, seen, openBook, autoBudget}. */
function sessionAnswer(v) {
  const unitVal = v.autoBudget ? (typeof v.autoBudget.autoUnit === 'object' ? v.autoBudget.autoUnit?.look : v.autoBudget.autoUnit) : null;
  const scatterPct = Math.round(100 * (v.autoBudget?.maxScatterShare ?? 0.25));
  const control = v.autoBudget?.control ? ` \`open-book/auto.png\` ${v.autoBudget.control.plan ? 'and \`open-book/auto-source.json\` are' : 'is'} the control Auto your painting is compared with (${v.autoBudget.autoStrokes} planned strokes). \`auto-plan/\` and \`auto-result/\`${v.autoBudget.control.plan ? '' : ' and \`open-book/auto-source.json\`'} hold another Auto plan, made from the current studies.` : '';
  // what a look's numbers measure each named form against: the middle study at L1 to L4, the original at L4b
  const measure = v.openBook ? 'the original' : 'the study';
  // L4b, seeded (l4b-seed.mjs): the session starts from L4B Auto's plan as its script, with that script's proof as look 0
  const seed = v.openBook ? v.autoBudget?.seed ?? null : null, m = seed?.missing ?? null;
  // the drawing under it, as its choice.json names it (l4b-seed.mjs seedChoice): none, or the prepared one with every line as Auto lays it
  const laid = { none: null, pencil: 'pencil', pen: 'ink' }[seed?.medium];
  if (seed && laid === undefined) throw new Error(`brief: the seed names no drawing medium (${seed.medium})`);
  const seedRule = seed ? `- **You start from a seed, not from blank paper.** \`script.json\` already holds a whole painting: the plan of L4B Auto, this project's open-book planner, written out as ${seed.passages} passages (washes, glazes and marks, each with its strokes in millimetres), ${seed.strokes} strokes of the ${v.autoBudget.maxStrokes} you may lay. \`choice.json\` names it with \`"medium": "${seed.medium}"\` (${laid ? `the prepared drawing under it in ${laid}, every line as Auto lays it` : 'no drawing under it'}). \`looks/0/\` is its proof, painted at the final size and dried, at no cost in look units: \`sheet.png\` (the dried sheet alone), \`beside.png\` (beside the original on the grid), \`script.json\`, and \`missing-forms.txt\` with \`missing-forms.json\`${m ? ` (${m.missing} catalogued marks missing and ${m.weak} weak, of ${m.judged} judged)` : ''}. Open the proof and the original before anything else.
- **Tone is already near; the open work is ${laid ? 'edges' : 'drawing'} and named forms.** The seed's broad values, colour and soft washes stand close to the original. What it lacks is ${laid ? '' : 'drawing: '}the small named forms that make the subject read (the features of a face, fingers and the gaps between them, a mast, a window, a branch), the contours where one form stops against another, small dark accents and small reserved lights. Spend your looks on those. Add passages of written strokes (or \`"marks"\` and \`"along"\` by catalogue id) over the seed, correct a passage whose colour or place is wrong, and remove one that hides a form. Do not rebuild the tone from nothing. You may still change or discard any part of the seed, or all of it.
- Edit the seed with code: it is too long to rewrite by hand. Load \`script.json\`, add, change or remove passages by \`id\`, write it back, and check it with \`./unpaint plan\`. A region look (\`./unpaint look --region x0,y0,x1,y1\`) paints only the passages touching that box at native size for its share of a look unit: use it to check a face, a hand or an edge. Finish each line of work with a whole-sheet look, since only a whole-sheet look is a proof.
` : '';
  const drawingRule = seed
    ? laid ? `- The seed lays the prepared drawing in ${laid} (\`"medium": "${seed.medium}"\`), every line as Auto lays it, and its \`choice.json\` has no \`"lines"\`. Compare drawing/all-lines.png and the source at native size and inspect drawing/lines.json by form and part. Where the source disagrees, weight or drop groups of lines in \`"lines"\`. Draw each contour once: a drawn line and a painted mark on the same edge read as a double outline. Check that your choice actually lays the lines you selected.`
      : `- The prepared drawing can carry drawing the seed lacks. The seed lays none (\`"medium": "none"\`). Compare drawing/all-lines.png and the source at native size and inspect drawing/lines.json by form and part. To lay it, set \`"medium"\` and choose its lines by form and part in \`"lines"\`, weighting or dropping groups where the source disagrees. Draw each contour once: a pencil line and a painted mark on the same edge read as a double outline. Check that your choice actually lays the lines you selected.`
    : '- Start with the prepared drawing when supplied. Compare drawing/all-lines.png and the source at native size. Inspect drawing/lines.json by form and part. Keep supported outlines, internal turns and fine structure. Edit individual groups or weights where the source disagrees. A blanket drop followed by a few accent lines loses the construction. Check that your choice actually lays the lines you selected.';
  const reserveRule = seed
    ? `- Keep the reserves. Find the original's lights (bare paper, small highlights, light edges) and check them on the proof. A light the seed covered is listed in missing-forms.txt: write it in the top-level \`lights\` array, or keep it out of the passage that covers it with \`"reserve"\`.`
    : `- Plan the reserves first. Find the original's lights (bare paper, small highlights, light edges) and write them in the top-level \`lights\` array before any wash, so no later passage covers them. Test proposed paper reserves against the original.`;
  const finalRule = seed
    ? `- **The best-scoring candidate is painted as the final.** Every script that compiles within the budget is kept as a candidate; the seed is candidate 0. After your last look each candidate that has a whole-sheet proof is scored against the original by one measure: the mean colour difference with proof and original both smoothed at about 6 mm and at 1.5 mm, plus the share of the judged catalogued marks the proof lacks (a tenth of the marks counts as one unit of colour difference). The lowest score is painted at full size, whatever \`choice.json\` names when you stop. A revision with no whole-sheet look cannot be chosen. A revision that scores worse than the seed loses to the seed.`
    : `- **The best-scoring candidate is painted as the final.** Every script that compiles within the budget is kept as a candidate. After your last look each candidate that has a whole-sheet proof is scored against the original by one measure: the mean colour difference with proof and original both smoothed at about 6 mm and at 1.5 mm, plus the share of the judged catalogued marks the proof lacks (a tenth of the marks counts as one unit of colour difference). The lowest score is painted at full size, whatever \`choice.json\` names when you stop. A revision with no whole-sheet look cannot be chosen; with no scored proof at all, what \`choice.json\` names is painted.`;
  const openBookRule = v.openBook
    ? `${seedRule}- **OPEN-BOOK OPTIMIZATION MODE (Level L4b):** Code may read the original. Your scripts and code (Python, NumPy, PIL, SciPy, Node, etc.) have **full unrestricted read access** to \`open-book/original.png\`, \`inputs/source.png\`, every study, \`auto-result/auto-painting.png\`, and every rendered look. Pictures are never put away, and no read by code is refused or penalised.
- Use the original in \`open-book/original.png\` as the sole target. It has the full image without the rulers and grid on inputs/source.png. After a whole-sheet look N, run \`python3 open-book/revise.py N strength structure\` to compare the dried sheet to the source. The tool can propose adjusted washes (strength.json), then add missing forms and directional brushwork (structure.json). It writes changed proposals under looks/N/. Inspect each change. Keep only marks that help the subject. Check the compiled plan and paint a complete proof before submission. Decide which shapes carry the subject before looking at Auto. Compare the dried sheet with the original at the same scale. Use broad value and colour differences to guide washes, and native crops to check edges and lost forms. Auto supplies a comparison and a budget. Its omissions and outlines carry no authority.
- Auto is optional. For a grid-free comparison use open-book/auto.png.${control} To inspect brush groups, run \`node open-book/import-auto.mjs inspect --auto open-book/auto-source.json --limit 12\`. Select only passages that match the original. In request.json put a selections array of objects. Give each a wash number from the listing, a unique id and optionally a brushGroup. simplifyTolMm sets the allowable path error in millimetres.
- Run \`node open-book/import-auto.mjs import --auto open-book/auto-source.json --base script.json --spec request.json --out draft.json --report changes.json\`. The draft is editable. Review changes.json for lost edges, reserves and paint handling. Delete unwanted passages and remove unused pigments with deletePigments if needed. Check the draft with ./unpaint plan before a look.
- Optimize the finished sheet for fidelity to the original. There is no reward for using fewer strokes${seed ? `: ${v.autoBudget.maxStrokes - seed.strokes} strokes of the ceiling are still unspent` : ''}. Spend the stroke ceiling wherever it brings the dried sheet closer to the original.
${drawingRule}
${reserveRule}
- ${seed ? 'Where a mass of the seed is off in value or colour (the regions list of missing-forms.txt), change that passage\'s paint or lay one glaze over it.' : 'Map light, middle and dark masses across the entire source.'} Model turning planes with connected transparent washes, changes of pigment and pressure, and groups of directed, tapered strokes at several widths. Vary wetness to keep soft transitions beside sharp accents. Follow the local material and direction of each form. Use real brush paths and do not tile the sheet with patches. Avoid tracing pixels, repeated speckles, uniform stripes and repainting.
${seed ? `- Compare each dried sheet to the source at whole-sheet and native scales. Check each major form for lost edges, missing drawing, wrong colour and unwanted marks. Use your code to find gaps in local contrast, inspect those places visually and revise the physical plan. Use the whole session: the author clock and the look units are there to be spent on the sheet.` : `- Make a complete first design before using most of your look budget. Compare its dried sheet to the source at whole-sheet and native scales. Check each major form for missing colour, lost edges, simplified texture and unwanted marks. Use your code to find gaps in broad coverage and local contrast. Inspect those places visually and revise the physical plan. Save enough effort to verify the revised whole sheet.`}
- How it is judged in benchmark matches. Elo matches weigh craft and process equally. A missing hand-in loses its matches.
- The stroke ceiling is twice ${v.autoBudget?.control ? "the control Auto's planned strokes" : "this study's Auto count"}${v.autoBudget ? `: **at most ${v.autoBudget.maxStrokes} strokes** (Auto planned ${v.autoBudget.autoStrokes} strokes${v.autoBudget.autoWashes != null ? ` across ${v.autoBudget.autoWashes} washes` : ''}${unitVal != null ? `; rendering unit ${unitVal}` : ''})` : ''}. Both the compiled plan and final paint strokes must fit. \`script.json\` has no size limit. Water and drawing lines are recorded separately. The session budget is unchanged.
- The catalogue. \`open-book/catalogue/\` holds the original read as data, all in sheet millimetres: \`catalogue.json\` has regions at three nested levels (\`r1\`, \`r2\`, ...; level 1 the broadest), reserves (\`w1\`, ...: the original's lights), marks (\`m1\`, ...: ridges, spots and edges, each with path or centre, width, colour, surround colour and salience, most salient first) and drawing lines (\`d1\`, ...). \`regions.csv\`, \`reserves.csv\`, \`marks.csv\` and \`drawing.csv\` are the same as tables. \`overlays/\` shows them on the original to look at (\`regions_1.jpg\` to \`regions_3.jpg\`, \`reserves.jpg\`, \`marks_top200.jpg\`, \`marks_top1000.jpg\`, \`drawing.jpg\`), and \`flat_1.png\` to \`flat_3.png\` are the regions as flat colour.
- Place by id. In a passage \`"shapes": ["r12", "w3"]\` takes those outlines as its region (their holes are kept out), \`"reserve": ["w3"]\` lays the passage round them, and a light's \`"shapes"\` takes ids too. \`"marks": ["m1", "m7", "d4"]\` in a \`strokes\`, \`touches\` or \`lift\` passage writes each mark as kit-brush strokes along its own path: the brush and pressure come from its measured width, a wide mark takes up to three strokes side by side, a long one is cut every 70 mm. The passage's \`paint\` is the mix, so put marks of like colour in one passage. A stroke \`{"along": "m12"}\` follows one mark with your own brush and pressure. Ids are turned into millimetres when \`./unpaint plan\` reads the script. Their strokes count toward the stroke ceiling as written strokes, never as scatter. Traced-shape numbers from \`resources/shapes.json\` still work beside ids.
- After each whole-sheet look, \`looks/N/missing-forms.txt\` (and \`missing-forms.json\`) lists the catalogued marks, regions and reserves that proof lacks, by id and place. Add or strengthen the forms that carry the subject. Leave grain alone.
- Compare proofs with the original by eye and by code as often as you like. Choose the drawing medium (\`"medium": "pencil"\`, \`"pen"\` or \`"none"\` in \`choice.json\`) by which reads closest to the original.
${finalRule}
- Scattered strokes (a \`strokes\` or \`touches\` passage with a region and no written strokes, or a \`lift\` with a \`count\`) may be **at most ${scatterPct}% of the plan's paint strokes**. \`./unpaint plan\` refuses a script over that share and gives the counts of written, referenced and scattered strokes. Use scatter only where the original has broken texture.
- Each whole-sheet look's \`numbers.txt\` measures every named form of your dried sheet against the original.`
    : `- Pictures (\`inputs/source.png\`, native source tiles \`inputs/source-tile-*.png\`, studies, and \`sees/N.png\`) are for your eyes only: input pictures are put away when you plan or look; \`./unpaint show inputs/source.png\` brings the subject back for ${v.showCost} of a look unit, a study for nothing, and \`./unpaint see x0,y0,x1,y1\` (or \`./unpaint see FORM NAME\`) writes a free native source zoom to \`sees/N.png\` (0 look units, up to 12 per try, image only). A program that reads a picture is refused, and that disqualifies the try. Data files may be read by code.${v.seen?.length ? `\n- ${seenAsk(v.seen)}` : ''}`;
  return `### How you answer: an open session

You have this folder and a shell. \`README.md\` lists the commands, the files and their formats.

- Your script is \`script.json\`; \`choice.json\` names it: \`{"kind": "script", "script": "script.json"}\`, and may add
  \`"medium"\`, \`"ink"\` and \`"lines": "my-lines.json"\`. What \`choice.json\` holds when you stop is painted at full
  size and filmed; that is your painting. A choice that does not compile is not painted (the last one that did is).
- \`./unpaint plan\` checks that the choice compiles. \`./unpaint look\` paints a look (\`--until N\`, \`--region\`);
  \`./unpaint cost\` prices one and paints nothing; \`./unpaint see x0,y0,x1,y1\` (or \`./unpaint see FORM NAME\`) writes
  a free native source crop to \`sees/N.png\` (0 units, up to 12 per try, image only); \`./unpaint status\` shows what is
  used. A whole look paints at half size and shows the dried sheet beside the subject and the middle study, the sheet at
  10, 25, 50, 75 and 100% of the strokes, and each named form measured against ${measure} and against your script. A
  region look (\`./unpaint look --region x0,y0,x1,y1\` or \`--region FORM NAME\`) paints the touching passages at native
  size, is priced by the box's share of the sheet area (\`boxArea / sheetArea\`), and writes \`looks/N/beside.png\` with
  zoomed native crops of your dried sheet, the full-resolution source, and the middle study side by side on a fine
  millimetre grid — use it to check your brushwork and mark scale against the source at 1:1.
- Steps: ${v.steps} tool calls. Returns to a choice you had already left: ${v.reverts}; after that a return is refused.
${openBookRule}`;
}

/**
 * The level block: what the level hands over and how it answers. `level` its name; `pictures` [{name, label, what,
 * px, pxPerMm}] in the order sent (rounds) or as files (session); `data` [names of the lists in Level data]; `notes`
 * lines said of the inputs; `session` (L4) the values of sessionAnswer, else rounds.
 */
export function levelBlock({ level, pictures, files = [], data = [], notes = [], session = null, forms = false }) {
  const pics = session ? pictures.map(p => pictureLine(p)) : pictures.map((p, i) => pictureLine(p, i));
  const hasTiles = pictures.some(p => /source-tile-/.test(p.name));
  const intro = session
    ? `In this folder; each whole-sheet picture covers the whole sheet on the millimetre grid${hasTiles ? ', and each `source-tile-*` covers its labelled sheet-mm box at native resolution' : ''}:`
    : `Pictures, attached once in this order; they stay in the conversation. Each whole-sheet picture covers the whole sheet on the millimetre grid${hasTiles ? ', and each `source-tile-*` covers its labelled sheet-mm box at native resolution' : ''}.`;
  return `${LEVEL_START}
## What you are given (level ${level})

${intro}

${[...pics, ...files.map(f => `- \`${f.name}\`: ${f.what}`)].join('\n')}
${notes.length ? `\n${notes.join('\n')}\n` : ''}${data.length ? `\nLevel data, at the end of this brief: ${data.join('; ')}.\n` : ''}
${session ? sessionAnswer(session) : roundsAnswer({ forms })}
${LEVEL_END}`;
}

/** The level's data at the end of the brief, after the appendix, as its own marked block: [{title, text}]. */
export function levelData(parts, heading = 'Level data') {
  if (!parts.length) return '';
  return `\n${LEVEL_START}\n## ${heading}\n\n${parts.map(p => `### ${p.title}\n\n${p.text.trim()}`).join('\n\n')}\n${LEVEL_END}\n`;
}

/**
 * The brief as sent: {text, version, templateSha256, sha256}. `sheet` {widthMm, heightMm}; `brushes` brushes.json's;
 * `paints` the box [{key, name}]; `paintsMost`; `looksMost`; `wallMinutes` (the clock, stated at every level); `given` levelBlock();
 * `data` levelData().
 */
export function briefFor({ sheet, brushes, paints, paintsMost, looksMost, lookWhole = 0.3, wallMinutes, given, data = '', template = fs.readFileSync(BRIEF_FILE, 'utf8'), openBook = false }) {
  if (!(wallMinutes > 0)) throw new Error('brief: every level states its clock; no wallMinutes given');
  const version = openBook ? L4B_BRIEF_VERSION : BRIEF_VERSION;
  if (openBook) template = openBookTemplate(template);
  const text = fill(template, {
    BRIEF_VERSION: version, LEVEL_GIVEN: given, LEVEL_DATA: data, SHEET_W: sheet.widthMm, SHEET_H: sheet.heightMm, PAINTS_MOST: paintsMost,
    KIT_LIST: Object.entries(brushes).filter(([k]) => !NOT_WASH.has(k)).map(([k, b]) => `${k}: ${b.width_mm}`).join(', '),
    PAINT_LIST: paints.filter(p => !NOT_OFFERED.has(p.key)).map(p => `- \`${p.key}\`: ${p.name}`).join('\n'),
    LOOKS_MOST: looksMost, LOOKS_WHOLE: Math.floor(looksMost / lookWhole + 1e-9),
    WALL_MINUTES: wallMinutes,
  });
  const left = text.match(/\b[A-Z]{2,}_[A-Z_]{2,}\b/g)?.filter(w => !['FORM_NAME'].includes(w));
  if (left?.length) throw new Error(`brief: ${[...new Set(left)].join(', ')} left unfilled`);
  return { text, version, templateSha256: sha(template), sha256: sha(text) };
}

/** The rule of the brief that holds pictures to looking (BRIEF.md), and what L4b is told in its place. */
const EYES_ONLY_RULE = /- Pictures are for your eyes only: no code may read their pixels\. No score, judgment or measurement against the\n  subject or a study is shown to you at any point\./;
const OPEN_BOOK_RULE = `- This level is open book: code may read the pixels of the original, the studies and every look. No score or judgment
  is shown to you; a look's numbers measure each named form of your sheet against the original.`;
/** BRIEF.md for the open-book side track: the eyes-only rule replaced. Throws when the rule is not found, so a changed template cannot leave both said. */
export function openBookTemplate(template) {
  if (!EYES_ONLY_RULE.test(template)) throw new Error('brief: the eyes-only rule was not found in BRIEF.md, so the open-book brief cannot replace it');
  return template.replace(EYES_ONLY_RULE, () => OPEN_BOOK_RULE);
}

/** The parts of SESSION-README.md that hold pictures to looking, and what an L4b folder's README.md says in their place. */
const README_EYES_ONLY = [
  [/\*\*No program may read a picture\.\*\*[\s\S]*?Do\nnot name a picture in a script\./, `**This level is open book: your code may read every picture.** The pictures are the subject (\`inputs/source.png\`,
and \`open-book/original.png\`, the same picture without rulers or grid), any native source tiles, source zooms
(\`sees/N.png\`), the studies, Auto's painting and each look's \`beside.png\`, \`stages.png\` and \`sheet.png\`. Open them
with your image viewer or read them with code. No read is refused.`],
  [/The subject, the studies and a handed painting lie in the folder when you start\. They are put away each time you\nplan or look\.[\s\S]*?every showing is counted\./, 'The pictures stay in the folder for the whole session: nothing is put away and `./unpaint show` is not needed.'],
  [/The\npictures are for your eyes only \(see the top of this page\): colour and place are judged by looking, and by the\nmillimetre grid every picture carries\./, 'Your\ncode may read the pictures too (see the top of this page); the millimetre grid every picture carries places things.'],
];
/** A session folder's README.md for L4b: every eyes-only passage replaced. Throws when one is not found. */
export function openBookReadme(text) {
  for (const [was, now] of README_EYES_ONLY) {
    if (!was.test(text)) throw new Error(`session: an eyes-only passage of README.md was not found (${String(was).slice(1, 40)}...), so the open-book README cannot replace it`);
    text = text.replace(was, () => now);
  }
  return text;
}

/** The brief with its level block and level data taken out: the same text at every level (a test and a record check). */
export const withoutLevel = text => text.replace(new RegExp(`${LEVEL_START}[\\s\\S]*?${LEVEL_END}`, 'g'), '').replace(/\n{3,}/g, '\n\n').trim();

/** The record of the brief a run sent: what record.author.brief holds. */
export const briefRecord = b => ({ version: b.version, templateSha256: b.templateSha256, sha256: b.sha256, words: b.text.split(/\s+/).filter(Boolean).length });

/**
 * The brief of an open session (L4), as TASK.md: the same brief, its level block naming the session's files. `packet`
 * preparePacket()'s (its pictures in `dir`); `handed` the level's handed folders (level4.mjs); `data` [{name, what}]
 * the data files beside the inputs; `v` {steps, reverts, showCost}. The rest as briefFor.
 */
export async function sessionBrief({ level, packet, handed, data = [], medium, studies, sheet, realSize = null, sourcePx = null, v, preparedDrawing = true, ...rest }) {
  const sized = async (file, tile = null) => {
    const m = await sharp(file).metadata();
    if (tile) return { px: [m.width, m.height], pxPerMm: tile.pxPerMm };
    return { px: [m.width, m.height], pxPerMm: +(1400 * m.width / 1480 / sheet.widthMm).toFixed(1) };
  };
  const pictures = [];
  for (const f of packet.files) {
    const stem = path.basename(f, '.png'), tile = packet.tiles?.[stem] ?? null;
    const [label, what] = pictureOf(f, { medium, studies, tiles: packet.tiles });
    pictures.push({ name: f, label, what, ...(await sized(path.join(packet.dir, f), tile)) });
  }
  const files = [...data], seen = [];
  for (const h of handed) for (const f of h.files) {
    const name = `${h.folder}/${f.name}`;
    if (f.picture) { const [label, what] = pictureOf(name, { medium, studies, tiles: packet.tiles }); pictures.push({ name, label, what, ...(await sized(f.from)) }); seen.push(name); } else files.push({ name, what: f.what });
  }
  const notes = [];
  if (preparedDrawing === 'opt-in') notes.push('The prepared drawing is optional and OFF by default (blank paper). Set `"medium"` to `"pencil"` or `"pen"` in `choice.json` (or select prepared lines in `"lines"`) only if you choose to lay it.');
  if (handed.some(h => h.folder === 'auto-result')) notes.push('Auto\'s plan and Auto\'s painting are given to read. What you hand in is your own script: Auto\'s plan is not a script and cannot be handed in.');
  notes.push(...sheetScaleNotes({ realSize, sheet, sourcePx }));
  return briefFor({ ...rest, sheet, given: levelBlock({ level, pictures, files, notes, session: { ...v, seen } }), ...(v?.openBook ? { openBook: true } : {}) });
}
