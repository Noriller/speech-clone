#!/usr/bin/env python3
"""
SpeechClone self-hosted TTS server (stdlib only).

Serves an OpenAI-compatible + simple TTS API for the SpeechClone Chrome
extension. Backends:

  TTS_ENGINE=espeak-ng   -> uses `espeak-ng` CLI (tiny, CPU, great on Raspberry Pi;
                            lower quality). apt install espeak-ng
  TTS_ENGINE=piper       -> uses `piper` CLI (neural, CPU-friendly; better quality).
                            https://github.com/rhasspy/piper ; set PIPER_MODEL=/path/to.onnx
  TTS_ENGINE=none        -> server runs but returns 503 (for testing the API shape)

Endpoints:
  GET  /health                 -> {"status":"ok",...}
  GET  /v1/audio/voices        -> {"voices":[...]}
  GET  /voices                 -> same
  POST /v1/audio/speech        -> OpenAI-compatible {model,input,voice,response_format,speed} -> audio/wav
                                  (also accepts {"text": ...})
  POST /tts                    -> simple {text,voice,model,speed} -> audio/wav
  OPTIONS *                    -> CORS preflight

Extra: response header `x-speech-marks` carries estimated word timings (JSON):
  [{"type":"word","startTime":s,"endTime":s,"start":charStart,"end":charEnd,"value":word}, ...]
Speed is applied client-side by the extension; the server renders at 1x.

Run on your PC (recommended) or this Pi:
  python3 server.py --host 0.0.0.0 --port 5050
Then point SpeechClone Options -> provider "Self-hosted", URL http://<this-machine>:5050
"""
import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ENGINE = os.environ.get("TTS_ENGINE", "").strip().lower()
PIPER_MODEL = os.environ.get("PIPER_MODEL", "").strip()
ESPEAK_BIN = os.environ.get("ESPEAK_BIN", "espeak-ng")
PIPER_BIN = os.environ.get("PIPER_BIN", "piper")
DEFAULT_VOICE = os.environ.get("DEFAULT_VOICE", "en" if ENGINE != "piper" else PIPER_MODEL)

WORD_RE = re.compile(r"[\w]+(?:['’\-][\w]+)*|[^\w\s]", re.UNICODE)


def detect_engine():
    if ENGINE:
        return ENGINE
    if shutil.which(PIPER_BIN) and PIPER_MODEL:
        return "piper"
    if shutil.which(ESPEAK_BIN):
        return "espeak-ng"
    return "none"


def list_voices(engine):
    voices = ["default"]
    if engine == "espeak-ng" and shutil.which(ESPEAK_BIN):
        try:
            out = subprocess.run([ESPEAK_BIN, "--voices"], capture_output=True, text=True, timeout=10).stdout
            for line in out.splitlines()[1:]:
                parts = line.split()
                if len(parts) >= 4:
                    voices.append(parts[3])  # language code
                    # voice name column
                    name = parts[3]
                    voices.append(parts[1] if len(parts) > 1 else name)
            # dedupe preserve order
            seen = set(); uniq = []
            for v in voices:
                if v and v not in seen:
                    seen.add(v); uniq.append(v)
            voices = uniq[:200]
        except Exception:
            pass
    elif engine == "piper":
        if PIPER_MODEL:
            voices = ["default", os.path.basename(PIPER_MODEL)]
    return voices


def synthesize(text, voice, engine):
    """Return (wav_bytes, None). Raises RuntimeError on failure."""
    text = text.strip() or " "
    tmpdir = tempfile.mkdtemp(prefix="speechclone-")
    out_wav = os.path.join(tmpdir, "out.wav")
    try:
        if engine == "espeak-ng":
            cmd = [ESPEAK_BIN, "-w", out_wav]
            v = None if voice in (None, "", "default") else voice
            if v:
                cmd += ["-v", v]
            cmd += ["--", text]
            r = subprocess.run(cmd, capture_output=True, timeout=60)
            if r.returncode != 0:
                raise RuntimeError(f"espeak-ng failed: {r.stderr.decode('utf-8','ignore')[:200]}")
        elif engine == "piper":
            model = PIPER_MODEL or (voice if voice not in (None, "", "default") else "")
            if not model:
                raise RuntimeError("piper engine requires PIPER_MODEL env or voice=model path")
            cmd = [PIPER_BIN, "-m", model, "-f", out_wav]
            r = subprocess.run(cmd, input=text.encode("utf-8"), capture_output=True, timeout=120)
            if r.returncode != 0 or not os.path.exists(out_wav):
                raise RuntimeError(f"piper failed: {r.stderr.decode('utf-8','ignore')[:200]}")
        else:
            raise RuntimeError("no TTS engine available (set TTS_ENGINE=espeak-ng|piper and install it)")

        with open(out_wav, "rb") as f:
            data = f.read()
        return data
    finally:
        try:
            if os.path.exists(out_wav):
                os.remove(out_wav)
            os.rmdir(tmpdir)
        except Exception:
            pass


def wav_duration_seconds(wav_bytes):
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as t:
            t.write(wav_bytes); path = t.name
        with wave.open(path, "rb") as w:
            frames = w.getnframes(); rate = w.getframerate() or 1
            return frames / float(rate)
    except Exception:
        return 0.0
    finally:
        try: os.remove(path)
        except Exception: pass


def word_weight(w):
    letters = re.sub(r"[^\w]", "", w, flags=re.UNICODE)
    weight = max(1, len(letters) or len(w) or 1)
    if re.search(r"[.!?…][\"'”’)\]]*$", w): weight += 3.2
    elif re.search(r"[,;:][\"'”’)\]]*$", w): weight += 1.6
    elif re.search(r"[\"'”’)\]]$", w): weight += 0.4
    if w.isdigit(): weight += min(2, len(w) * 0.15)
    return weight


def estimate_marks(text, duration):
    tokens = list(WORD_RE.finditer(text))
    words = [(m.group(0), m.start(), m.end()) for m in tokens if not m.group(0).isspace()]
    # keep only "word-ish" tokens for timing; punctuation attaches via weights
    wordish = [(m, s, e) for (m, s, e) in words if re.search(r"\w", m, re.UNICODE)]
    if not wordish:
        return []
    weights = [word_weight(m) for (m, s, e) in wordish]
    total = sum(weights) or 1
    dur = max(0.05, duration or 0.0)
    pad = min(0.05, dur * 0.03)
    usable = max(0.02, dur - 2 * pad)
    marks = []
    t = pad
    for (m, s, e), wt in zip(wordish, weights):
        wdur = usable * wt / total
        marks.append({"type": "word", "startTime": round(t, 4), "endTime": round(t + wdur, 4), "start": s, "end": e, "value": m})
        t += wdur
    return marks


class Handler(BaseHTTPRequestHandler):
    server_version = "SpeechCloneTTS/0.1"

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization")
        self.send_header("Access-Control-Expose-Headers", "x-speech-marks,Content-Type")

    def log_message(self, fmt, *args):
        sys.stderr.write("[speechclone-tts] " + (fmt % args) + "\n")

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def do_GET(self):
        engine = detect_engine()
        if self.path in ("/health", "/", "/v1/health"):
            self._json({"status": "ok", "engine": engine, "voices": list_voices(engine)}); return
        if self.path in ("/voices", "/v1/audio/voices", "/v1/voices"):
            self._json({"voices": list_voices(engine), "engine": engine}); return
        if self.path in ("/v1/models",):
            self._json({"data": [{"id": "speechclone", "object": "model"}]}); return
        self._json({"error": "not found"}, 404)

    def do_POST(self):
        engine = detect_engine()
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            self._json({"error": "invalid JSON"}, 400); return

        if self.path in ("/v1/audio/speech", "/tts", "/v1/tts"):
            text = payload.get("input") or payload.get("text") or payload.get("ssml") or ""
            text = re.sub(r"<[^>]+>", " ", text)  # strip SSML tags minimally
            voice = payload.get("voice") or payload.get("model") or DEFAULT_VOICE or "default"
            if self.path != "/tts":
                voice = payload.get("voice") or DEFAULT_VOICE or "default"
            try:
                wav = synthesize(text, voice, engine)
            except RuntimeError as e:
                self._json({"error": str(e)}, 503); return
            marks = estimate_marks(text, wav_duration_seconds(wav))
            body = wav
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("x-speech-marks", json.dumps(marks))
            self.end_headers()
            self.wfile.write(body)
            return

        self._json({"error": "not found"}, 404)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT", "5050")))
    args = ap.parse_args()
    engine = detect_engine()
    print(f"SpeechClone TTS server on http://{args.host}:{args.port} engine={engine}", file=sys.stderr)
    if engine == "none":
        print("WARNING: no TTS engine found. Install espeak-ng (apt install espeak-ng) or piper, or set TTS_ENGINE.", file=sys.stderr)
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
