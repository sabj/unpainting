#!/usr/bin/env python3
"""OpenAI-compatible proxy on :8080 that keeps one vLLM model on :8000 and swaps it when a request names the other.
score.py's local route reads every job of one judge before the next, so a batch swaps at most once."""
import json, os, signal, subprocess, threading, time, urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

UP = "http://127.0.0.1:8000"
ARGS = {
    "Qwen/Qwen3.8-27B": ["--max-num-seqs", "64", "--max-model-len", "16384", "--gpu-memory-utilization", "0.92"],
    "google/gemma-4-31b-it": ["--max-model-len", "12288", "--gpu-memory-utilization", "0.97"],
}
TOKEN = open("/root/score/token").read().strip()
lock = threading.Lock()
state = {"model": None, "proc": None}
LOG = open("/root/score/swapproxy.log", "a", buffering=1)


def log(*a):
    LOG.write(time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a) + "\n")


def ready():
    try:
        with urllib.request.urlopen(UP + "/v1/models", timeout=5) as r:
            return json.load(r)["data"][0]["id"]
    except Exception:
        return None


def ensure(model):
    if state["model"] == model:
        return
    with lock:
        if state["model"] == model:
            return
        log("swap", state["model"], "->", model)
        subprocess.run("pkill -f 'vllm.entrypoints.openai.api_server'", shell=True)
        for _ in range(60):
            if not ready():
                break
            time.sleep(2)
        time.sleep(8)
        state["proc"] = subprocess.Popen(["python3", "-m", "vllm.entrypoints.openai.api_server", "--model", model, "--port", "8000"] + ARGS[model],
                                         stdout=open(f"/root/score/vllm-{model.split('/')[-1]}.log", "a"), stderr=subprocess.STDOUT, start_new_session=True)
        for _ in range(240):
            if ready() == model:
                state["model"] = model
                log("ready", model)
                return
            if state["proc"].poll() is not None:
                log("vllm died", model)
                raise RuntimeError("vllm died")
            time.sleep(5)
        raise RuntimeError("vllm not ready")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _fwd(self, body=None):
        req = urllib.request.Request(UP + self.path, data=body, method=self.command, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=1800) as r:
                data, code = r.read(), r.status
        except urllib.error.HTTPError as e:
            data, code = e.read(), e.code
        except Exception as e:
            data, code = json.dumps({"error": str(e)}).encode(), 502
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _auth(self):
        if self.headers.get("Authorization") != "Bearer " + TOKEN:
            self.send_response(401); self.send_header("Content-Length", "0"); self.end_headers()
            return False
        return True

    def do_GET(self):
        if not self._auth():
            return
        if self.path.startswith("/v1/models"):
            data = json.dumps({"object": "list", "data": [{"id": m, "object": "model"} for m in ARGS]}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
            return
        self._fwd()

    def do_POST(self):
        if not self._auth():
            return
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        try:
            model = json.loads(body).get("model")
        except Exception:
            model = None
        if model in ARGS:
            try:
                ensure(model)
            except Exception as e:
                data = json.dumps({"error": str(e)}).encode()
                self.send_response(503); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
                return
        self._fwd(body)


if __name__ == "__main__":
    state["model"] = ready()
    log("start; loaded:", state["model"])
    ThreadingHTTPServer(("127.0.0.1", 8080), H).serve_forever()
