#!/bin/bash
# up.sh: start the token-checking swap proxy on :8080 and a cloudflared quick tunnel to it
for i in $(seq 1 120); do curl -sf 127.0.0.1:8000/v1/models >/dev/null && break; sleep 5; done
setsid nohup python3 /root/score/swapproxy.py > /root/score/swapproxy.out 2>&1 < /dev/null &
setsid nohup cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8080 > /root/score/tunnel.log 2>&1 < /dev/null &
sleep 12; grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' /root/score/tunnel.log | head -1; tail -2 /root/score/swapproxy.log
