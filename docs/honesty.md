# Honesty

Auto can read the target while it plans. From the first mark on, a guard seals the target's pixels and the maps made from them. In the default mode Auto can still ask for a whole shape's average colour. With `--notargetlooks 1` it can't even do that.

A model's script gets no masking fluid made from the target's whites. It has to paint around them or list them in `lights`. Its code can't sample the target or keep strokes because they lower pixel error.

| `--targetguard` | Reading the target while painting |
|---|---|
| `gentle` (default) | blocked; looks at a whole shape allowed |
| `hard` (or `strict`) | like `gentle`, capped at `--lookbudget N` looks (default 2,500) |
| `warn` | recorded, not blocked, for debugging |
| `off` | no guard |

In a blocking mode, reading a single cell stops the run. Each run writes `target-guard.json` (mode, looks, blocked reads, and a verdict: `painted`, `copied` or `unguarded`) and `cheat-risk.json`.

Code: [target guard](../bench/guard/no-target.mjs), [map guard](../bench/guard/seal-maps.mjs), [cheat risk](../bench/guard/cheat-risk.mjs).

```sh
node bench/guard/promote-check.mjs work/my-picture   # no target reads, risk recorded
node bench/guard/cheat-test.mjs                      # four deliberate ways to read the image get blocked
node bench/guard/lint-target-use.mjs                 # looks for hill climbing and reads while painting; part of npm test
```

The benchmark's guard for a model's own code is in the [rules](../bench/docs/rules.md#open-session-l4). How finished paintings are scored: [judging](judging.md).
