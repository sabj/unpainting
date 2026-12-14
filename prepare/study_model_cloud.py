# study_model_cloud.py JOBS.json: Qwen-Image-Edit-2511 + Lightning 8-step LoRA (diffusers QwenImageEditPlusPipeline, true_cfg 1),
# the cloud port of prepare/study_model.py (same sizing: cap 1024 x 1024 of area (1.05 MP), round down to 16, Lanczos back to source size).
# A job is {"src", "out", "prompt" (text), "seed", optional "pre" (study_pre.py steps: the input is simplified first)}. Existing outputs are skipped. One log line per job.
import hashlib, json, os, sys, time
import torch
from PIL import Image
from diffusers import QwenImageEditPlusPipeline
from study_pre import simplify

# The model works at most at AREA pixels: the edit pipeline encodes the input picture at 1024 x 1024 of area, and a larger
# canvas than that reference (0.6 and the first 0.6.1 studies used 1.7 MP) makes the Lightning model fill flat passages with stair-stepped, mosaic-like
# rectangles (Turner's hillside, Prout's edges, the jaggies on Mittens and Tiepolo). Measured: work/061-studies/README.md.
AREA = 1024 * 1024
def size_for(w, h, sc=1.0):
    W0, H0 = round(w * sc), round(h * sc)
    k = min(1.0, (AREA / (W0 * H0)) ** 0.5)
    return int(W0 * k) // 16 * 16, int(H0 * k) // 16 * 16, W0, H0

jobs = json.load(open(sys.argv[1]))
pipe = QwenImageEditPlusPipeline.from_pretrained("Qwen/Qwen-Image-Edit-2511", torch_dtype=torch.bfloat16).to("cuda")
pipe.load_lora_weights("lightx2v/Qwen-Image-Edit-2511-Lightning", weight_name="Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors")
pipe.fuse_lora(); pipe.set_progress_bar_config(disable=True)
for j in jobs:
    if os.path.exists(j["out"]): continue
    os.makedirs(os.path.dirname(j["out"]), exist_ok=True)
    im = Image.open(j["src"]).convert("RGB"); W, H, W0, H0 = size_for(im.width, im.height)
    if j.get("long"):   # a smaller working size: the model works at LONG px on the long side, the result is brought back up
        k = j["long"] / max(im.width, im.height); W, H = round(im.width * k / 16) * 16, round(im.height * k / 16) * 16
    t = time.time()
    # "cache": the simplified input made ahead (the same pre steps, at W x H), so slow mean-shift runs on the CPU in parallel
    inp = Image.open(j["cache"]).convert("RGB") if j.get("cache") and os.path.exists(j["cache"]) else simplify(im, W, H, j.get("pre"))
    r = pipe(image=[inp], prompt=j["prompt"], negative_prompt=" ", true_cfg_scale=1.0,
             num_inference_steps=8, width=W, height=H, generator=torch.Generator("cuda").manual_seed(int(j["seed"]))).images[0]
    r.convert("RGB").resize((W0, H0), Image.LANCZOS).save(j["out"])
    print(json.dumps(dict(out=j["out"], promptSHA256=hashlib.sha256(j["prompt"].encode()).hexdigest(), seed=j["seed"],
                          steps=8, true_cfg=1, long=j.get("long"), pre=j.get("pre"), gen=f"{W}x{H}", size=f"{W0}x{H0}", s=round(time.time() - t, 1))), flush=True)
