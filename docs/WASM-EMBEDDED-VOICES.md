# Embedded voices

Two providers synthesize speech entirely inside the extension, in an offscreen
document, using ONNX Runtime Web (WASM, with optional WebGPU).

## Kokoro-82M — provider `embedded`

- 28 English voices (`af_*`, `am_*`, `bf_*`, `bm_*`), 24 kHz.
- q8 on CPU/WASM, fp32 on WebGPU; roughly 80 MB / 330 MB of model data.
- English-only in this bundle: the phonemizer ships English eSpeak data, so
  upstream pt-BR voices (`pf_dora`, …) cannot be phonemized here.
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
- COOP `same-origin` + COEP `credentialless` enable `crossOriginIsolated`,
  which allows multi-threaded WASM (`embeddedThreads`).
- ORT initialization is one-shot: after a failed init, reload the extension or
  recreate the offscreen document.

## Licenses

- Kokoro-82M: Apache-2.0.
- Supertonic-3: OpenRAIL-M (use restrictions apply; review before
  redistribution).
- ONNX Runtime Web: MIT.
