# Spore Studies

Mushroom plates in ink and watercolour, painted live: [open it](https://sabj.github.io/unpainting/demos/fungi/).

| Random paints a new plate | Drag to turn | Morph |
| --- | --- | --- |
| <img src="../thumbs/fungi-paint.webp" width="260" alt="A plate painting itself from blank paper: ink line by line, then washes under the brush"> | <img src="../thumbs/fungi-turn.webp" width="260" alt="The plate turning a full circle in 3D"> | <img src="../thumbs/fungi-morph.webp" width="260" alt="A fly agaric morphing into a field mushroom and back"> |

| | | |
| --- | --- | --- |
| [<img src="plates/amanita.webp" width="260" alt="Fly agaric">](https://sabj.github.io/unpainting/demos/fungi/?type=amanita-1) | [<img src="plates/morel.webp" width="260" alt="Morel">](https://sabj.github.io/unpainting/demos/fungi/?type=morel-1) | [<img src="plates/chanterelle.webp" width="260" alt="Chanterelle">](https://sabj.github.io/unpainting/demos/fungi/?type=chanterelle-1) |
| [<img src="plates/oyster.webp" width="260" alt="Oyster mushroom">](https://sabj.github.io/unpainting/demos/fungi/?type=oyster-1) | [<img src="plates/honey-fungus.webp" width="260" alt="Honey fungus">](https://sabj.github.io/unpainting/demos/fungi/?type=agaric-4) | [<img src="plates/bolete.webp" width="260" alt="Bolete">](https://sabj.github.io/unpainting/demos/fungi/?type=bolete-1) |
| [<img src="plates/inkcap.webp" width="260" alt="Shaggy inkcap">](https://sabj.github.io/unpainting/demos/fungi/?type=inkcap-1) | [<img src="plates/chicken-of-the-woods.webp" width="260" alt="Chicken of the woods">](https://sabj.github.io/unpainting/demos/fungi/?type=bracket-6) | [<img src="plates/coral.webp" width="260" alt="Coral fungus">](https://sabj.github.io/unpainting/demos/fungi/?type=coral-1) |
| [<img src="plates/lions-mane.webp" width="260" alt="Lion's mane">](https://sabj.github.io/unpainting/demos/fungi/?type=tooth-1) | [<img src="plates/amanita-woodland.webp" width="260" alt="Fly agaric in woodland">](https://sabj.github.io/unpainting/demos/fungi/?type=amanita-1&background=1&scene=woodland) | [<img src="plates/honey-fungus-log.webp" width="260" alt="Honey fungus on a fallen log">](https://sabj.github.io/unpainting/demos/fungi/?type=agaric-4&background=1&scene=fallen-log) |

The palette button opens the plate in [Paint Lab](https://sabj.github.io/unpainting/demos/lab/).

Code: `mushrooms.mjs`. Tests: `node --test demos/fungi/mushrooms.test.mjs`.

`npm run bench:render` paints six seeded plates on the CPU and GPU sheets and reports time, memory, CPU against GPU agreement and a fingerprint per plate (`the retired render-bench/`).
