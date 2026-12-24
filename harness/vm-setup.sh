#!/bin/bash
# Run on a render VM by harness/vm-sync.mjs: bash vm-setup.sh REPO. The VM is a Linux image with an NVIDIA GPU, PyTorch
# and apt, started as root with NVIDIA_DRIVER_CAPABILITIES=all (pytorch/pytorch:2.5.1-cuda12.4-cudnn9-runtime is one).
# Beside REPO it expects code.tgz (git archive of the checkout), data.tgz (the preparation files) and drawprep.tgz
# (prepared drawings, may be empty). First run: the system packages, Node 25, the segmentation Python packages and
# checkpoint, and the Vulkan driver file. Every run: REPO made again from the archives as a git repository whose
# HEAD:src is the sender's, then SRCTREE=, DIRTY= and ADAPTER: lines for vm-sync.mjs to check.
set -euo pipefail
REPO=${1:?vm-setup.sh REPO}; UP=$(dirname "$REPO"); export DEBIAN_FRONTEND=noninteractive PIP_BREAK_SYSTEM_PACKAGES=1
if [ ! -e "$UP/.unpainting-vm-ready" ]; then
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends ca-certificates curl wget xz-utils git libatomic1 libvulkan1 vulkan-tools ffmpeg libgl1 libglib2.0-0 >/dev/null
  NODE=$(curl -fsSL https://nodejs.org/dist/latest-v25.x/ | grep -o 'node-v25[0-9.]*-linux-x64.tar.xz' | head -1)
  curl -fsSL "https://nodejs.org/dist/latest-v25.x/$NODE" | tar xJ -C /opt && ln -sf /opt/node-v25*/bin/* /usr/local/bin/
  python3 -m pip install -q opencv-python-headless scikit-image scipy segment-anything
  wget -q -O "$UP/sam_vit_b_01ec64.pth" https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth
  # the stock NVIDIA Vulkan driver file names libGLX_nvidia, which cannot start without a display; WebGPU then paints
  # on a software adapter without a word. This one names the EGL library.
  mkdir -p /etc/vulkan/icd.d
  printf '{"file_format_version":"1.0.1","ICD":{"library_path":"libEGL_nvidia.so.0","api_version":"1.4.357"}}\n' > /etc/vulkan/icd.d/nvidia_egl.json
  touch "$UP/.unpainting-vm-ready"
fi
# Dawn checks the arguments of every indirect dispatch with a buffer and a dispatch of its own. On NVIDIA's Vulkan that takes
# 0.6 ms each time, and a half-size painting makes 400,000: 412 s of painting on an RTX 4090, 102 s with the checks off, the same
# sheet. node on the VM therefore starts with them off; DAWN_FLAGS from outside wins, and backend.json records it (dawnFlags).
rm -f /usr/local/bin/node
printf '#!/bin/sh\nexport DAWN_FLAGS="${DAWN_FLAGS-enable-dawn-features=skip_validation}"\nexec %s "$@"\n' "$(ls -d /opt/node-v25*/bin/node | tail -1)" > /usr/local/bin/node && chmod +x /usr/local/bin/node
rm -rf "$REPO" && mkdir -p "$REPO/data" && cd "$REPO"
tar -xzf "$UP/code.tgz"
tar -xzf "$UP/data.tgz" -C data
if [ -s "$UP/drawprep.tgz" ]; then tar -xzf "$UP/drawprep.tgz"; fi
mkdir -p .venv-seg/bin .venv-lines/bin work/models
ln -sf "$(command -v python3)" .venv-seg/bin/python && ln -sf "$(command -v python3)" .venv-lines/bin/python
ln -sf "$UP/sam_vit_b_01ec64.pth" work/models/sam_vit_b_01ec64.pth
npm ci --no-audit --no-fund >/dev/null
git init -q && git add -A >/dev/null && git -c user.email=vm@localhost -c user.name=vm commit -qm sync
echo "SRCTREE=$(git rev-parse HEAD:src) DIRTY=$(git status --porcelain -- src | wc -l | tr -d ' ')"
node -e 'import("webgpu").then(async ({create})=>{const a=await create([]).requestAdapter({powerPreference:"high-performance"});console.log("ADAPTER:",a?`${a.info.vendor} ${a.info.device} ${a.info.description}`:"none")})'
