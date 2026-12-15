# Scoring (0.6)

Two open-weight judges read every painting blind: Qwen 3.8 27B and Gemma 4 31B (the `open2` panel). The published 0.6 scores ran them in BF16 on vLLM on one H100.

## What they judge

- **Quality**: the original, the painting and Auto's painting of the same picture. Whole sheet plus a 1:1 detail crop. 4 readings per judge, A/B then B/A, so the order cancels out.
- **Process**: 10 progress stills from blank paper to the finish, as a contact sheet next to Auto's. Same 4 readings. The judges use the [human-ness rubric](human-ness-rubric-06.md).

## Elo

The headline number.

- Each painting is a match against Auto's painting of the same picture. Head-to-head matches against other models' paintings are added on top.
- A match is worth the share of readings it won.
- Quality Elo comes from the quality readings, Process Elo from the process readings. Combined scores each match as the mean of the two, then fits one rating.
- Auto 0.6 = 1000. +200 means winning about 3 matches in 4.
- A run that fails is a lost match.
- 95% intervals are a bootstrap over paintings.

Ladders and how to refit them: [bench/elo06](../elo06/README.md).

The older gated score `C = Q × min(1, H / 65)` is still in `results.json` as a side view.

## Core 5

<!-- rel06:count:start -->`140` paintings scored (`135` by models, `5` by Auto; `1` model failure, counted as a lost match); `135` matches against Auto and `409` head-to-head<!-- rel06:count:end -->.

<!-- rel06:subjects:start -->
| Subject | Paintings scored | Best L4 painter | Won vs Auto (quality) |
|---|---:|---|---:|
| **Mittens** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Turner** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Manet** | 27 | Codex Astra 6.3 [Med] | 100.0% |
| **Prout** | 26 | Codex Astra 6.3 [Med] | 100.0% |
| **White Ships** | 27 | Codex Astra 6.3 [Med] | 50.0% |
<!-- rel06:subjects:end -->

## Running it

```sh
# Hosted (needs OPENROUTER_API_KEY)
JUDGE_ROUTE=openrouter python3 bench/scorer/score.py \
  --profile 0.6 --human-mode versus-auto --out OUT AUTO_RUN MODEL_RUN...

# Your own vLLM server, on an 80 GB GPU as root, with the scorer on the same box. swapproxy.py on
# :8080 starts vLLM on :8000 with the judge a request names, and swaps when the other is asked for.
pip install vllm scipy scikit-image    # or start from the vllm/vllm-openai image and add the last two
mkdir -p /root/score && openssl rand -hex 16 > /root/score/token
python3 bench/elo06/vm/swapproxy.py &
export JUDGE_LOCAL_TOKEN=$(cat /root/score/token)
JUDGE_ROUTE=local JUDGE_LOCAL_URL=http://127.0.0.1:8080 JUDGE_LOCAL_API=openai JUDGE_LOCAL_PARALLEL=8 \
  JUDGE_LOCAL_TAGS="Qwen/Qwen3.8-27B=Qwen/Qwen3.8-27B,google/gemma-4-31b-it=google/gemma-4-31b-it" \
  python3 bench/scorer/score.py --profile 0.6 --human-mode versus-auto --out OUT AUTO_RUN MODEL_RUN...

# Elo against Auto from those readings
ELO06_READINGS=OUT/readings python3 bench/elo06/elo3.py OUT/results.json --out OUT
```

`--profile 0.6` picks the `open2` panel, the whole + detail quality prompt and the 0.6 rubric. `--only-kind sequence` re-reads only the process stills.

## Notes

- `score.py` refuses a model run unless Auto's run of the same picture is in the same batch.
- Don't compare raw scores across scorer versions. To compare releases, pair their paintings head to head and refit on the same scale, like the [Auto 0.1 → 0.6 ramp](../elo06/ramp/README.md).
- Cost charts use wait-free API cost: list-price tokens minus the turns where a model only polled `./unpaint wait` (`scripts/readme/cost_util.py`). Real spend is higher.
