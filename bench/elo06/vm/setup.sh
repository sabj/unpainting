#!/bin/bash
mkdir -p /root/score
curl -sL -o /usr/local/bin/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /usr/local/bin/cloudflared
setsid nohup python3 -m vllm.entrypoints.openai.api_server --model Qwen/Qwen3.8-27B --port 8000 --max-num-seqs 64 --max-model-len 16384 --gpu-memory-utilization 0.92 > /root/score/vllm-Qwen3.8-27B.log 2>&1 < /dev/null &
(setsid nohup hf download google/gemma-4-31b-it > /root/score/gemma-dl.log 2>&1 < /dev/null &)
echo setup done
