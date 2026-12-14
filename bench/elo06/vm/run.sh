#!/bin/bash
# run.sh <bundle dir>: judge a bundle next to the judges (swap proxy on :8080)
export H2H_SCORER=/root/h2h/repo/bench/scorer JUDGE_LOCAL_URL=http://127.0.0.1:8080 JUDGE_LOCAL_TOKEN=$(cat /root/score/token) JUDGE_LOCAL_PARALLEL=${PAR:-48}
cd /root/h2h && python3 h2h.py run $1 > $1.log 2>&1
echo "exit $?" >> $1.log
