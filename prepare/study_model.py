# study_model.py JOB...: the pictures the image model makes for a subject: its three colour studies (prompts study_1, study_2, study_3),
# its pencil lay-in (l1) and, for a pen-and-wash picture, its ink line (e6). One job is IMAGE|OUT|PROMPT|SCALE|SEED.
# Model: Qwen-Image-Edit 2511, 8-bit MLX (mflux), with the Lightning 8-step LoRA, guidance 1, 8 steps. Sizing: SCALE the
# source, cap at 1024 x 1024 of area for a colour study
# (AREA; 1.7 MP for the line prompts), round down to 16, bring the result back to the scaled size (Lanczos). The prompts are the
# files in prepare/prompts/ (PROMPT = their name, or @FILE for another text). Every line it prints (prompt, steps,
# seed, sizes) is the generation record the registry reads: keep the log (studies.sh appends it to
# $UNPAINT_PREP/guides/tools/study-model.log).
# Needs: a Python with mflux (run this file under it), about 54 GB of memory, and UNPAINT_STUDY_LORA = the path of
# Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors (lightx2v/Qwen-Image-Edit-2511-Lightning). UNPAINT_STUDY_MODEL
# names another copy of the model (default mlx-community/qwen-image-edit-2511-8bit, fetched by mflux on first use).
# One job at a time on a machine: studies.sh holds a lock.
import hashlib, sys, os, time
HERE = os.path.dirname(os.path.abspath(__file__))
from study_levels import LEVELS
from study_pre import RECIPES, simplify
PROMPTS = (*LEVELS, "study_middle", "study_glaze", "study_faithful", "l1", "e6", *RECIPES)
# A recipe (study_pre.RECIPES, e.g. study_middle_b2) is a prompt given a simplified source: its pre steps run on the input first.
def prompt_of(pid):
    if pid in RECIPES: pid = RECIPES[pid][0]
    f = pid[1:] if pid.startswith("@") else os.path.join(HERE, "prompts", pid + ".txt")
    if not pid.startswith("@") and pid not in PROMPTS: sys.exit("study_model: prompt %r is none of %s, nor @FILE" % (pid, ", ".join(PROMPTS)))
    return open(f).read().strip()
class SkipNegative:
    """With guidance 1 the guided noise equals the positive prediction, so the second (negative-prompt) pass is skipped:
    every other transformer call returns the previous result. Exact, not an approximation."""
    def __init__(self, tr): self.tr, self.last, self.n, self.on = tr, None, 0, False
    def __getattr__(self, k): return getattr(self.tr, k)
    def __call__(self, *a, **k):
        if not self.on: return self.tr(*a, **k)
        self.n += 1
        if self.n % 2 == 0: return self.last
        self.last = self.tr(*a, **k); return self.last
# The model works at most at AREA pixels: the edit pipeline encodes the input picture at 1024 x 1024 of area, and a larger
# canvas than that reference (0.6 and the first 0.6.1 studies used 1.7 MP) makes the Lightning model fill flat passages with stair-stepped, mosaic-like
# rectangles (Turner's hillside, Prout's edges, the jaggies on Mittens and Tiepolo). Measured: work/061-studies/README.md.
# Colour studies (prompts study_*) use AREA; the line prompts (l1, e6) keep LINE_AREA, unchanged and not re-measured.
AREA = 1024 * 1024
LINE_AREA = 1.7e6
def size_for(w, h, sc, area=AREA):
    """(generated W, H, output W, H) for a w x h source at scale sc."""
    W0, H0 = round(w * sc), round(h * sc)
    k = min(1.0, (area / (W0 * H0)) ** 0.5)
    return int(W0 * k) // 16 * 16, int(H0 * k) // 16 * 16, W0, H0
if __name__ == "__main__":
    jobs = [j.split("|") for j in sys.argv[1:]]
    if not jobs or any(len(j) != 5 for j in jobs): sys.exit("usage: study_model.py IMAGE|OUT|PROMPT|SCALE|SEED ...")
    for j in jobs: prompt_of(j[2])   # every prompt is read before the model is loaded
    lora = os.environ.get("UNPAINT_STUDY_LORA")
    if not lora or not os.path.isfile(lora): sys.exit("UNPAINT_STUDY_LORA is not set to the Lightning 8-step LoRA file (prepare/README.md, \"The image model\")")
    import mlx.core as mx
    from PIL import Image
    from mflux.models.common.config import ModelConfig
    from mflux.models.qwen.variants.edit.qwen_image_edit import QwenImageEdit
    model = QwenImageEdit(model_path=os.environ.get("UNPAINT_STUDY_MODEL") or "mlx-community/qwen-image-edit-2511-8bit", model_config=ModelConfig.qwen_image_edit_2511(), lora_paths=[lora], lora_scales=[1.0])
    proxy = SkipNegative(model.transformer); object.__setattr__(model, "transformer", proxy)
    for img, out, pid, sc, seed in jobs:
        im = Image.open(img).convert("RGB"); W, H, W0, H0 = size_for(im.width, im.height, float(sc), AREA if pid.startswith('study_') else LINE_AREA)
        tmp = out + ".in.png"; simplify(im, W, H, RECIPES.get(pid, (None, []))[1]).save(tmp)
        proxy.on, proxy.n = True, 0; t = time.time()
        prompt = prompt_of(pid)
        prompt_digest = hashlib.sha256(prompt.encode()).hexdigest()
        with open(img, 'rb') as source:
            input_digest = hashlib.sha256(source.read()).hexdigest()
        r = model.generate_image(seed=int(seed), prompt=prompt, image_paths=[tmp], num_inference_steps=8, guidance=1.0, width=W, height=H)
        r.save(out + ".raw.png"); r = Image.open(out + ".raw.png").convert("RGB").resize((W0, H0), Image.LANCZOS); r.save(out); os.remove(tmp); os.remove(out + ".raw.png")
        print(f"{out}: prompt={pid} pre={RECIPES.get(pid, (None, []))[1]} promptSHA256={prompt_digest} inputSHA256={input_digest} steps=8 guidance=1 seed={seed} gen={W}x{H} out={W0}x{H0} time={time.time()-t:.0f}s peak={mx.get_peak_memory()/1e9:.1f}GB", flush=True)
