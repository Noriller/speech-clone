# SpeechClone self-hosted voice server

A tiny, **dependency-free** (Python 3 stdlib) TTS server so you can read with
your own voices on your machine. It runs locally; nothing is sent to a cloud
service unless you point the extension at one.

## TL;DR

```bash
# 1) install a speech engine (pick one)
sudo apt install espeak-ng                 # tiny, CPU, even a Raspberry Pi
# or Piper (better quality, CPU): https://github.com/rhasspy/piper
#    then:  TTS_ENGINE=piper PIPER_MODEL=/path/to/voice.onnx python3 server.py

# 2) run
python3 server.py --host 0.0.0.0 --port 5050

# 3) in Chrome: SpeechClone → Options → Provider = "Self-hosted",
#    Server URL = http://localhost:5050   (or http://<this-machine-IP>:5050 for another device)
#    Style = "OpenAI-compatible", click "Test connection".
```

## What it serves

- `GET  /health` → `{status, engine, voices}`
- `GET  /v1/audio/voices` / `GET /voices` → `{voices:[...]}`
- `POST /v1/audio/speech` → **OpenAI-compatible**: `{model, input, voice, response_format, speed}` → `audio/wav`
- `POST /tts` → simple: `{text, voice, model, speed}` → `audio/wav`
- CORS `*` (so the extension can call it); optional `Authorization: Bearer <key>`.
- Response header `x-speech-marks`: estimated per-word timings JSON for precise highlighting.

Speed is applied **client-side** by the extension (`playbackRate`); the server
renders at 1x. `response_format` other than `wav` is accepted but WAV is returned.

## Engines (`TTS_ENGINE=...`)

| engine | quality | CPU | notes |
|--------|---------|-----|-------|
| `espeak-ng` | basic | tiny — **works on Raspberry Pi 400** | `apt install espeak-ng`; voices = language codes/names |
| `piper` | good | light — Pi-friendly | `piper` binary + `PIPER_MODEL=voice.onnx`; voice=model path |
| `none` | — | — | API shape only, returns 503 |

**Better voices on your real PC** (not needed on the Pi): run any OpenAI-compatible
server instead — e.g. **Piper**, **Kokoro**, **XTTS**, **Coqui**, **Silero**, or
OpenAI itself — and set Options → Server URL + key. Kokoro especially is small and
high-quality on CPU. If a server also returns word timings, SpeechClone uses them
for tighter highlighting.

## Notes

- Bind `--host 0.0.0.0` to reach it from another machine on your LAN.
- On an HTTPS page, `http://localhost` is allowed; for `http://<LAN-IP>` you may
  need to serve TTS over HTTPS or relax mixed content. The extension always runs
  this fetch from its own origin, and audio is played from a `blob:` URL.
- This Pi (Raspberry Pi 400) can run `espeak-ng`; heavy neural models are better
  on your PC.
