# Unpainting: It's All a Pigment of Your Imagination

`unpainting` is a Node.js watercolor and ink simulator. It paints an input image one brushstroke at a time. It specializes in the rather obscure and somewhat useless goal of making incomplete paintings.

* It does not use a black-box neural net or pixel-by-pixel hill climbing... to actually implement the brushstrokes.[^nn]
* It combines watercolor physics with planning and execution tools for large language models (LLMs) to make transparent paintings. Models with vision and reasoning do best. This is not efficient!!!
* You can stop or rewind a painting at any point between blank page and finished product. At every point it should look as if a human painted it, in the painting behavior as well as the pixels. In theory.
* It doesn't actually make the painting! It only unmakes them, so you can't start with a photo. It will almost always make something worse than where you started, but it's about the journey.
* It is designed so that you can run it and its associated benchmarks locally (or with cheap open source model calls to help if needed)

<p align="center"><img src="docs/img/hero-rosewalk.webp" alt="Yale Rosewalk: original photo, stylized target, and the painting building from blank paper through ink drawing and washes to the finished painting"></p>

<p align="center">Yale Rosewalk. Target made with an image generator from a photo by Carol M. Highsmith (Library of Congress).</p>

Try the [quick start](#try-it), paint by hand in [Paint Lab](https://sabj.github.io/unpainting/demos/lab/), watch mushrooms paint themselves in [Spore Studies](https://sabj.github.io/unpainting/demos/fungi/), or take a painting apart [layer by layer](https://sabj.github.io/unpainting/demos/layers/). This is just a side experiment, so caveat emptor. And apologies for some Git repo slop, stale claims, or weird overfittings -- this is 99.9% AI code and 99% AI documentation so, you know, good luck.

## Why model paint drying

<p align="center">Why not.</p>

<div align="center">

<table>
<tr>
<td align="center" width="25%"><a href="https://sabj.github.io/unpainting/demos/lab/"><img src="demos/thumbs/lab.webp" width="180" alt="A heart with an arrow through it, painted in Paint Lab"><br>Paint Lab, to try it</a></td>
<td align="center" width="25%"><a href="https://samjackson.org/writing/whats-a-painting-anyway-part-1/"><img src="docs/img/thumb-blog.webp" width="180" alt="The Mona Lisa painted several ways, from the blog post's header"><br>Blog post on the motivations</a></td>
<td align="center" width="25%"><a href="docs/reading-list.md"><img src="docs/img/thumb-reading.webp" width="180" alt="Titles of papers from the literature review"><br>Literature review, to see more</a></td>
<td align="center" width="25%"><a href="https://sabj.github.io/unpainting/demos/"><img src="demos/thumbs/fungi-paint.webp" width="180" alt="A mushroom plate painting itself from blank paper"><br>More demos</a></td>
</tr>
</table>

</div>

## How it works

1. Make a line drawing and colour studies. An open image model (Qwen-Image-Edit) turns the target into a clean line drawing and three flat colour block-in studies. SAM cuts out named forms ([ink & studies](docs/ink.md)).
2. Paint it with code alone. This is Auto. It traces the drawing into ordered pen or pencil lines on cold-press paper. Then it lays overlapping wet-in-wet and dry-brush washes, light to dark, on the GPU with WebGPU. A guard keeps the target's pixels sealed while it paints ([how it paints](docs/how-it-paints.md), [the guard](docs/honesty.md)).
3. Give the same brushes to models, at levels L1 to L4. Frontier LLMs get some or all of those inputs plus painting tips. They write their own scripts from bare paper and check half-size test paintings as they work ([what the model gets](docs/what-the-model-gets.md)).
4. Judge the results. Two open-weight vision judges, Qwen 3.8 27B and Gemma 4 31B, run locally or through OpenRouter. They compare two paintings of the same picture at a time: the finished paintings for quality, the build-ups for process. The matches give an Elo ladder with Auto 0.6 = 1000 ([scoring](bench/docs/scoring.md)).

<p align="center"><a href="docs/how-it-paints.md"><img src="docs/img/pipeline-summary.webp" width="900" alt="Unpainting 0.6 four-step flow on Mittens: 01 Studies and Drawing, 02 Automated Painting on WebGPU, 03 Hand to Models (L1–L4), and 04 Blind Judging"></a></p>

A big goal is to paint in a way that looks human. We try to stop many forms of cheating, like these two ([the guard](docs/honesty.md)):

<p align="center"><img src="docs/img/cheat-white-ships.webp" width="912" alt="Sargent's White Ships four times: the target; cheat #1, a hill-climber that keeps random dabs only when they match the photo better; cheat #2, strokes replayed with paint sampled from the photo's pixels; and Fair Mode (0.6), building up stroke by stroke with zero target pixel reads."></p>

## Try it

Start with a picture already in watercolor or ink-and-wash style. A photo gives poor results.

| Task | What you need |
|---|---|
| Bundled examples (`quick-start`, `example:*`) | [Node.js 25+](https://nodejs.org/en/download) + `npm ci` (a WebGPU GPU, or `--gpu auto` for CPU) |
| MP4 replay videos | `ffmpeg` (optional; pass `--video 0` to skip) |
| Own pictures, tracing, SAM & scoring | Python 3 + `pip install -r` [`requirements.txt`](requirements.txt) (+ `sam_vit_b_01ec64.pth` for SAM) |
| Model benchmark runs | A model CLI: `claude` or `codex` (signed in or with an API key), `agy` or `muse` (signed in). For judging, `OPENROUTER_API_KEY` or local models |

```sh
git clone https://github.com/sabj/unpainting.git
cd unpainting
npm ci
npm run quick-start          # 5-second graded wash → work/plan-graded-wash/result.png
npm run example:animal       # Tiepolo, Punchinello Riding a Camel (bundled drawing + study)
npm run example:portrait     # Sargent, A Tramp (bundled study, no drawing)
```

Layout: [`src/`](src/README.md) · [`prepare/`](prepare/README.md) · [`harness/`](harness/README.md) · [`bench/`](bench/README.md) · [`demos/`](demos/README.md) · [`scripts/`](scripts/README.md) ([getting started](docs/running.md), [benchmark setup](bench/README.md#run-it)).

```sh
npm run unpaint -- paint mittens-closeup-qs plan                     # plan or paint a prepared subject
npm run unpaint -- benchmark --out work/bench-06 --set core --pool local
npm run unpaint -- status work/bench-06
```

## Benchmark

[unpaint-bench](bench/README.md) gives AI models the simulator's brush and pen on the 5 Core pictures ([credits](bench/PICTURES.md)). Models can look at the target but never read its pixels. The two judges from step 4 compare paintings two at a time, and the matches give an Elo rating with Auto 0.6 = 1000.

| Level | Inputs given to the model | Mode |
|---|---|---|
| L1 | Source picture + script format | Fixed rounds |
| L2 | L1 + three colour block-in studies | Fixed rounds |
| L3 | L2 + opt-in drawing, named forms, traced shapes, Auto plan | Fixed rounds |
| L4 | Same inputs as L3 | Isolated shell (`python3` + `./unpaint`) |

<p align="center"><a href="docs/what-the-model-gets.md"><img src="docs/img/auto-vs-model-inputs.webp" width="900" alt="The four pictures a model sees at L2 (Mittens and three colour studies), followed by its finished painting"></a></p>

<p align="center"><a href="bench/README.md"><img src="docs/img/bench-elo-06.svg" width="900" alt="Unpainting 0.6 L4 leaderboard: Combined Elo with 95% intervals, plus Quality and Process Elo, against Auto 0.6 at 1000"></a></p>

<p align="center"><picture><source srcset="docs/img/mittens-process-l4.webp" type="image/webp"><img src="docs/img/mittens-process-l4.gif" width="820" alt="Mittens animated from blank paper to finish: the target, Auto 0.6 and Auto 0.5.2 on the top row; Codex, Gemini and Claude flagships in the middle row and their mid tiers below, each at L4 with its Elo"></picture></p>

<p align="center">Mittens, v0.6. Top: target and Auto. Middle: each family's flagship; bottom: its mid tier. All L4 [Med]; number = Elo (Auto 0.6 = 1000). Target: photo by Sam Jackson made into a watercolour image with an image generator.</p>

<p align="center"><a href="https://sabj.github.io/unpainting/demos/bench-06/"><img src="docs/img/benchmark-overview.webp" width="1200" alt="Mittens and Prout's Laundresses: the target or original, Auto 0.6, and paintings by the top five L4 painters"></a></p>

Full tables, findings, and setup: [unpaint-bench](bench/README.md) · [0.6 Explorer](https://sabj.github.io/unpainting/demos/bench-06/) · [what the model gets](docs/what-the-model-gets.md) · [rules](bench/docs/rules.md) · [scoring](bench/docs/scoring.md) · [changelog](CHANGELOG.md) ([how Auto improved, 0.1 → 0.6](CHANGELOG.md#how-auto-improved-01--06)). Older V1–V5 rounds: [leaderboard](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/leaderboard.md), [gallery](https://github.com/sabj/unpainting/blob/v0.3.2/bench/results/gallery.md).

## References and license

- [The essay about how this was built](https://samjackson.org/writing/whats-a-painting-anyway-part-1/)
- [Reading list](docs/reading-list.md)
- [Contributing](CONTRIBUTING.md)
- Code: MIT ([LICENSE](LICENSE)). Painter output from public-domain inputs: CC BY 4.0. Bundled photos and third-party credits: [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

[^nn]: Pretrained models are used only before painting starts: image models make the line drawing and block-in studies, and SAM finds regions in the target ([reading list](docs/reading-list.md)).
