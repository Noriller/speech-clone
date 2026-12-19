# Embedded voices

Two providers synthesize speech entirely inside the extension, in an offscreen
document, using ONNX Runtime Web (WASM, with optional WebGPU).

## Kokoro-82M — provider `embedded`

- English voices (`af_*`, `am_*`, `bf_*`, `bm_*`) plus multilingual upstream
  voices: `pf_dora`/`pm_alex`/`pm_santa` (pt-BR), `ef_dora`/`em_alex` (es),
  `ff_siwis` (fr), `hf_alpha`/`hm_omega` (hi), `if_sara`/`im_nicola` (it),
  `jf_alpha`/`jm_kumo` (ja), `zf_xiaobei`/`zm_yunjian` (zh); 24 kHz.
- q8 on CPU/WASM, fp32 on WebGPU; roughly 80 MB / 330 MB of model data.
- The vendored eSpeak-NG voice data is multilingual, but it only ships
  `en_dict`; the per-language dictionaries live in `vendor/espeak/`
  (`pt, es, fr, hi, it, ja, cmn`, ~2MB) and are written into the eSpeak
  filesystem at startup. kokoro-js is patched to derive the eSpeak language
  from the voice prefix (`p` → `pt-br`, `e` → `es`, `f` → `fr`, `h` → `hi`,
  `i` → `it`, `j` → `ja`, `z` → `cmn`) instead of forcing English, strip
  eSpeak's `(en)`/`(xx)` language-switch markers, and skip English-only text
  normalization / IPA rewrites for other languages. The Kokoro tokenizer is
  phoneme-based, so symbols outside its vocabulary are dropped: expect good
  pt/es/fr/it, usable hi, and degraded ja/zh (tones and some fricatives are
  lost).
- Model and voice embeddings are fetched once from Hugging Face and cached by
  transformers.js.

## Supertonic-3 — provider `supertonic`

- 10 voices (M1–M5, F1–F5), 31 languages including English and Portuguese,
  44.1 kHz.
- Four ONNX graphs (duration predictor, text encoder, vector estimator,
  vocoder) plus `tts.json`, a unicode indexer and voice styles.
- `pt-BR` is mapped to `pt`; the same voice speaks every language.
- ~380 MB of model data, cached in CacheStorage (`supertonic-models-v1`) after
  the first download.

## Runtime rules

- ONNX Runtime `.mjs`/`.wasm` files are shipped in `vendor/ort/`; no remote
  code is loaded. CSP is `script-src 'self' 'wasm-unsafe-eval'`.
- Models are *data*: they are downloaded from Hugging Face at runtime and
  cached. They can also be shipped locally by pointing the model setting at an
  extension URL.
- `scripts/package.py --bake-models` produces a fully offline build: it ships
  every file the runtime can request (all Kokoro voices, both ONNX dtypes the
  runtime selects between, all Supertonic graphs and voice styles) and patches
  the runtime to never fall back to the network (`allowRemoteModels=false`,
  local Supertonic `MODEL_BASE`).
- COOP `same-origin` + COEP `credentialless` enable `crossOriginIsolated`,
  which allows multi-threaded WASM (`embeddedThreads`).
- ORT initialization is one-shot: after a failed init, reload the extension or
  recreate the offscreen document.

## Licenses

- Kokoro-82M: Apache-2.0.
- Supertonic-3: OpenRAIL-M (use restrictions apply; review before
  redistribution).
- ONNX Runtime Web: MIT.
