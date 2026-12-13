# Project notes / handoff

## What this is

SpeechClone: a Chrome Manifest V3 read-aloud extension with word + sentence
highlighting, a draggable player, per-site toggles, speed control, and both
embedded (Kokoro, Supertonic) and self-hosted TTS.

## Layout

```
.
├── README.md
├── docs/
│   ├── GMAIL.md
│   ├── WASM-EMBEDDED-VOICES.md
│   └── HANDOFF.md
└── clone/
    ├── manifest.json
    ├── src/            content.js, content.css, background.js, shared.js
    ├── offscreen/      offscreen.html, offscreen.js
    ├── popup/          popup.html, popup.js, popup.css
    ├── options/        options.html, options.js, options.css
    ├── icons/
    ├── server/         server.py (self-hosted Piper / espeak-ng TTS)
    └── vendor/         kokoro.bundle.js, supertonic.bundle.js, ort/, README-kokoro.md
```

## Verified working (Chrome/Chromium on Linux, CDP-driven)

- Supertonic-3 end to end on WASM and WebGPU: 4 sessions, en + pt, real
  44.1 kHz WAV output, sentence pipeline and highlighting.
- Kokoro-82M end to end on WASM, with and without the player debug panel.
- Player panel: live status, pipeline, stop clears it, close removes it,
  one reading tab at a time (starting elsewhere restores the first tab's DOM).
- Failure cap + DOM restoration; speed 0.25–5 with prefetch target
  `X + ceil(X × speed)`; Portuguese; model-base switching with recovery.
- Progress display for downloads/session creation/denoise steps in the panel
  and minimized pill; Supertonic model cache in CacheStorage.

## Fixed in the Chrome session

- WebGPU stall: concurrent synthesis on the same ORT sessions produced
  `Session already started` / `Session mismatch`. All Supertonic work is now
  serialized through an ORT gate.
- `init()` ignored model-base changes and could commit stale state after a
  reset during initialization. It now validates the base and uses an init
  generation token.
- Offscreen sessions are invalidated on backend/thread/model-base changes.
- Settings race at page load (`prepareAndStart` now awaits the first load).
- Offscreen documents cannot use `chrome.storage`; engine progress is relayed
  offscreen → background → reading tab.
- The background retries the first TTS message until the offscreen listener is
  ready.
- Supertonic model files are cached in CacheStorage (the HTTP cache evicts
  entries that large).

## Open items

- WebGPU was exercised on an Intel iGPU; NVIDIA dGPU behavior is unverified.
- Hover/click jump, auto speed-up in every mode, the self-hosted server and a
  real logged-in Gmail session were not re-tested in the last session.
- ORT version skew inside the vendored bundles (inlined `1.22.0-dev` vs shipped
  `1.22.0` glue) remains; rebuilding the bundles against a matched ORT release
  is the proper fix.

## Loading the extension in Chrome 159+

`--load-extension` is ignored in recent Chrome. With
`--enable-unsafe-extension-debugging`, call
`Extensions.loadUnpacked({ path })` on the browser CDP websocket instead.
Headless WebGPU needs
`--enable-gpu --enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan`.
