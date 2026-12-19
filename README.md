# SpeechClone

A self-hostable Chrome extension that reads pages aloud with word-by-word
highlighting, a draggable player, per-site toggles, adjustable speed and
embedded or self-hosted text-to-speech.

## Features

- **Word + sentence highlighting** synced to audio timing, with two color
  profiles and click/hover-to-jump.
- **Auto-scroll that follows the reading position** and lets go when you
  scroll away: reading keeps going, the player shows a **⌖ Back to reading**
  button, and the follow re-attaches on play/resume, next/prev sentence,
  rewind/forward or a click on any word.
- **Draggable player** with a compact minimized pill, play/pause, rewind,
  forward, sentence navigation and speed `0.25x–5x`.
- **Read page, selection or block**; per-block play buttons; per-site enable
  rules; reading limited to one tab at a time.
- **Embedded voices**: Kokoro-82M (English) and Supertonic-3 (31 languages
  including English and Portuguese) run locally through ONNX Runtime Web in an
  offscreen document. Models are downloaded once and cached.
- **Self-hosted voices**: a stdlib-only Python server for Piper or espeak-ng
  with OpenAI-compatible `/v1/audio/speech` and a simple `/tts` endpoint.
- Keyboard shortcuts (rebindable at `chrome://extensions/shortcuts`),
  favorite voices/sources with custom names, auto speed-up, prefetching,
  debug pipeline.

## Install (development)

```bash
# 1) load the extension
#    chrome://extensions -> Developer mode -> Load unpacked -> clone/
# 2) optionally run the local voice server
python3 clone/server/server.py --port 5050
```

No build step and no dependencies: the extension is plain MV3 files, and the
server uses only the Python standard library.

In Chrome 159+ the `--load-extension` command-line switch is ignored; load the
unpacked folder from `chrome://extensions` (or via CDP
`Extensions.loadUnpacked`).

## Voice providers

| Provider | Where it runs | Notes |
| --- | --- | --- |
| Browser | built-in `speechSynthesis` | no setup |
| Kokoro | embedded (WASM/WebGPU) | 28 English voices |
| Supertonic | embedded (WASM/WebGPU) | 10 voices, 31 languages, en + pt |
| Self-hosted | your machine / LAN | Piper or espeak-ng via `clone/server/` |

See `docs/WASM-EMBEDDED-VOICES.md` for embedded details and
`clone/server/README.md` for the server.

## Privacy

Reading happens locally. With embedded voices only model files are downloaded
(from Hugging Face) and cached; page text never leaves the machine. The
models-baked package ships those files, so it needs no network at all. The
self-hosted provider sends text only to the server URL you configure.

## Docs

- `clone/README.md` — extension architecture, settings and providers.
- `docs/GMAIL.md` — Gmail support and diagnostics.
- `docs/WASM-EMBEDDED-VOICES.md` — embedded TTS runtime notes.
- `docs/HANDOFF.md` — current status, verified scenarios and open items.

## Build & packaging

There is no build step: the extension is plain MV3 files in `clone/`. The
packaging script copies it and can optionally bake the models in:

```bash
python3 scripts/package.py                       # -> dist/SpeechClone
python3 scripts/package.py --zip                 # + zip archive
python3 scripts/package.py --bake-models         # + Kokoro & Supertonic (fully offline)
python3 scripts/package.py --bake-models kokoro  # only one provider
```

The baked package is fully offline: it contains every file the runtime can
request (all Kokoro voices, both ONNX dtypes it selects between, all Supertonic
graphs and voice styles) and the runtime is patched to never fall back to the
network.

GitHub Actions:

- `.github/workflows/ci.yml` — on every push/PR: `node --check` all JS,
  validate JSON, compile the Python files, package, upload the zip artifact.
- `.github/workflows/embedded-models.yml` — manual dispatch:
  downloads the models during the run, produces the models-baked zip artifact.
- `.github/workflows/release.yml` — on a `v*` tag: builds both packages and
  publishes them as GitHub Release assets (`SpeechClone-<version>.zip` and
  `SpeechClone-<version>-models.zip`).

The models-baked package is ~430 MB (Kokoro, q8 + fp32), ~400 MB
(Supertonic) or ~830 MB (both); the plain extension is ~8 MB.


## License

GPL-3.0-or-later (`LICENSE`). This is required in practice by the bundled
eSpeak-ng phonemizer (GPL-3.0). Downloaded or baked model data keeps its own
license: Kokoro-82M is Apache-2.0, Supertonic-3 is OpenRAIL-M (use
restrictions apply).

## Third-party components and licenses

- `vendor/kokoro.bundle.js` bundles kokoro-js / transformers.js (Apache-2.0)
  with eSpeak-ng WASM and ONNX Runtime Web (MIT); see `vendor/README-kokoro.md`.
- `vendor/supertonic.bundle.js` bundles the Supertonic pipeline with ONNX
  Runtime Web (MIT).
- Kokoro-82M model: Apache-2.0. Supertonic-3 model: OpenRAIL-M (use
  restrictions apply).
