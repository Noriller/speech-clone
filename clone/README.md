# SpeechClone

A **self-hostable** Chrome extension that reads pages aloud with
**word-by-word highlighting as it reads**, a draggable player, per-site
toggles, speed control and embedded or self-hosted text-to-speech.

> Works with **no setup** (browser voices) and with **your own TTS server**.

## Features

- **Word + sentence highlighting as it reads**, synced to audio timing
  (uses backend word-timings when available; otherwise a smart per-word estimator
  scaled to the real audio duration). Auto-scroll. Configurable colors.
  Non-destructive DOM (original page restored when you stop).
- **Start / Stop / Start-on-selection shortcuts** (+ extra keys; rebindable at
  `chrome://extensions/shortcuts`). Right-click context menu too.
  - Start reading — `Alt+Shift+S` (page)
  - Stop reading — `Alt+Shift+X`
  - Start reading **selection** — `Alt+Shift+A`
  - Toggle reading — assign a key at `chrome://extensions/shortcuts`
  - Toggle on this site — `Alt+Shift+T`
  - (assign yourself) Play/Pause, rewind, forward, prev/next sentence, speed ±
- **Toggle on/off per site** (+ global on/off). Per-site per-domain rules.
- **Voice choosing**: **(a)** browser `speechSynthesis`, **(b)** fully **embedded
  in-browser WASM voice** (Kokoro-82M, no server; downloads model once; `wasm`
  CPU / WebGPU + CPU fallback), **(c)** self-hosted server voice list. Draggable
  player shows the picker.
- **Debug in Options** *(flag `debugEnabled`, hidden by default; draggable
  pipeline additionally requires `debugOnPlayer`)*: live provider/voice/speed/
  current-sentence diagnostic snapshot;
  consecutive failures + last error; **per-sentence pipeline grid** for `pending`,
  `queued`, `rendering`, `ready`, `playing`, `current-paused`, `played`, `failed`,
  `pruned`/`cleared`; ready ✓ vs complete ✔; **exactly one currently playing
  sentence**; cache + in-flight keys; **prefetch target/in-stock/ahead/rendering/
  queued/ready/pending/failed**, X/P/B + scheduler `wanted`, `canStart`, `toRequest`,
  `nextToRequest`, `queuedToRender`, `waitingToRender`, `nextPhrases`, currently
  rendering; schedule + audio timing; ORT/Supertonic session + WASM diagnostics;
  recent events; stable polling (no flashing; in-place updates; transient errors
  retain last good view + events); diagnostics target reading tab, not Options;
  **draggable player** has compact `Rendering` + `Queued to render`, counts +
  per-sentence pipeline; **stop reading clears rendering + queued + ready +
  complete + failed + cache + in-flight + rendering metadata**; no rebuild per word;
  **Copy diagnostic report** (API keys + passwords + secrets excluded; provider
  errors scrubbed); raw JSON; auto-refresh; content equivalent
  `window.SpeechClone.debug()` (**content-script** console, not page main world).
- **Live pages (Gmail, SPAs):** stop/close unwraps word spans in place (no
  `innerHTML` snapshot), word click/hover listeners are aborted on stop, and a
  `MutationObserver` rescans when the message body is re-rendered or hidden
  while reading, continuing at the same sentence text.
- **Single reading tab / one player:** only one tab can read; starting in another
  tab stops + restores + removes panels in all others; panels are not created on
  idle tabs; `sc-panel-close`, **×**, `stop-reading`, `sc-panel-close` cleanup
  removes `sc-player`; `renderPanel` only shows explicitly opened `panelVisible`
  panel; `renderGeneration` + cache clears invalidate late renders; stop reading
  in one tab clears its reading + prefetch + rendering + queued + ready + played
  + failed + rendering metadata + cache; no background reading in other tabs.
- **Favorite voices**: star current voice (**☆/★**); per-provider **Favorites**
  at top of picker; **quick toggle / cycle** `‹ ›`, popup, shortcuts
  (`toggle-favorite-voice`, `next-favorite-voice`, `prev-favorite-voice`); saved
  `favoriteVoices` `[{provider,voice,label}]`, cycle order = list order; voice
  change re-synthesizes from current sentence. `af_heart`, `af_bella`, …
- **Speed `0.25x` → `5x`**, 0.05 steps (<1x supported), plus quick controls;
  saved speed applies at startup + every sentence + currently playing audio;
  `a.load()` source reset doesn't reset playback rate; re-apply after
  `loadedmetadata`, preserve pitch; speed persists across sentences + blocks.
- **Auto increase speed** — gradually ramps up as you listen, either
  adaptively by words or after every N sentences; cap configurable.
- **Multi-threading** for embedded WASM (Kokoro): `embeddedThreads`, **0 = use
  all CPU cores**, N caps; `numThreads`; `crossOriginIsolated` (manifest sets
  COOP/COEP); single-thread fallback. Requires session restart. 
- **Preload-ahead / prefetch** `prefetchCount` **X (≥1)**: keep **X + ceil(X ×
  speed)** sentences **in stock** ahead. **Rolling scheduler `pumpPrefetch()`, not
  a batch:** request phrases **in order**; current sentence synthesized first;
  when one is consumed or finishes preloading, start the next. 
  **`prefetchParallelism` P (≥1):** `1` = synthesize **one phrase at a time**;
  `P>1` = up to **P** phrases **in flight in parallel** (still in order;
  `inFlightPrefetch`; helps multi-core PCs / servers / WebGPU; FIFO
  single-thread voices serialize; no help if synthesis < real-time).
  Smooths gaps when synthesis is faster than playback; harmless when `browser`
  voice; memory/queue tradeoff; `synthCache`.
- **Rewind / forward** (configurable seconds) + **previous / next sentence**.
- **Click-to-listen** `clickToListen`. **Click any word** (or sentence / block
  play button) → **jump + read from there**. Word-level seeking:
  - **audio providers** (`embedded`/`selfhosted`/cloud): `jumpToWord(i)` finds
    `word.sentence`, `playSentence(sentenceIdx, 0, wordIdx)`; once per-word
    `schedule` is built `audio.currentTime = schedule[i].start`; if already in
    that sentence seek; `sc-word` click handlers (capture); click `sc-play-btn`.
  - **`start-reading-selection`** `sc-word` too. 
  - **browser `speechSynthesis`**: can't seek inside an utterance; **restart
    sentence** (word-precise seeking needs audio); `jump`. 
- **Hover-to-listen** `hoverToListen`. Hover a word/sentence → **`.sc-hover-word`
  + `.sc-in-hover` overlay** on current sentence + word; **click hovered word →
  jump**; `mouseover`/`mouseout`; hover block `sc-play-btn`.
- **Play buttons**: start reading from any block; big play/pause.
- **Draggable side player** (shadow-DOM, persists position + collapsed state).
- **Sticky auto-scroll**: follows the reading word, but scrolling away from it
  detaches the follow (reading continues, `⌖ Back to reading` appears in the
  player / minimized pill) instead of yanking the page back on every word.
  Play/resume, next/prev sentence, rewind/forward and word clicks re-attach it;
  scrolling back onto the reading position re-attaches it too.
- Read **page**, **selection**, or from a **block**. Readability-lite extraction.
- Dyslexic-friendly font, sentence/word highlight styling.

## Self-hosted / local voices  ← the point

Default provider is **browser speechSynthesis** (no setup, offline).

**Embedded WASM voices (no server at all).** Switch provider to **Kokoro-82M**
or **Supertonic-3** (`embedded` / `supertonic`); plus `browser`. 
**Piper is supported only via `selfhosted`, NOT embedded.** Piper-embedded was
tried + dropped: Chrome MV3 CSP blocks `@diffusionstudio`'s `blob:` pthread
phonemizer workers; `piper-tts-web` needs rebuilding + asset paths. **Piper
works today = `selfhosted` + `clone/server/server.py TTS_ENGINE=piper
PIPER_MODEL=voice.onnx`, or any Piper OpenAI-compatible server;** `pt_BR-
faber-medium`, `en_US-*`, `en_GB-*`, `pt_BR-edresson-low`, 13-language Piper. 

**Supertonic provider status:** `supertonic` provider + offscreen +
Supertonic-3 `M1-M5/F1-F5`, `lang` (`pt`,`en`,31+`na`, `pt-br→pt`), `speed`,
`steps=8`, ~380MB; ORT patched `Pa`/`Oa`/`Qp`, `wr`, `scPrefix`, `scMjs`,
`scWasm`; extension-local matching ORT `ort-wasm-simd-threaded.jsep.mjs` +
**`.jsep.wasm`, NOT `ort-wasm-simd-threaded.wasm`**; `webgpu` + `wasm`
`executionProviders` + CPU fallback. **ORT `.wasm` initialization + ONNX session
creation verified** (invalid test model reached ORT `protobuf parsing failed`;
no `d is not a function`); **actual Supertonic audio not verified**; verify on
a PC with real Supertonic-3 `onnx/` + `voice_styles/`.

**Supertonic cache vs embedded packaging:** current `fetchBin`/`fetchJson`
uses `fetch`, not explicit `CacheStorage`; Supertonic `sessions` + voice
`styles` are in-memory; model shards are **not** inside `clone/vendor/`; first
use fetches `onnx/tts.json`, `onnx/unicode_indexer.json`,
`onnx/duration_predictor.onnx`, `onnx/text_encoder.onnx`,
`onnx/vector_estimator.onnx`, `onnx/vocoder.onnx`, and
`voice_styles/{M1-M5,F1-F5}.json` from `Supertone/supertonic-3`. To embed
fully, ship those + matching ORT assets, point `modelBase` / `model` at
`chrome.runtime.getURL("vendor/supertonic-3/")`, forward `model` from content →
offscreen → `EmbeddedSupertonic`, and add `connect-src 'self'` if CSP restricts
it. Chrome Web Store maximum supported extension ZIP package size is **2GB**;
~380MB fits, but package/install/download/review/model-license costs matter.
Remote **model data** can be downloaded at runtime; remote **JS/WASM code**
cannot. ORT WASM init failures poison ORT; reload extension / recreate offscreen
after fixing paths. 

**Kokoro embedded** `embedded`: English voices verified (~330MB fp32 on
WebGPU / ~80MB q8 on CPU), WebGPU + CPU, speed and preload. The bundled
eSpeak-NG voice data is multilingual but ships only `en_dict`, so I add the
small per-language eSpeak dictionaries (`vendor/espeak/`, ~2MB) and my patched
kokoro-js derives the eSpeak language from the voice prefix, exposing the
upstream multilingual voices: `pf_dora`/`pm_alex`/`pm_santa` (pt-BR),
`ef_dora`/`em_alex` (es), `ff_siwis` (fr), `hf_alpha`/`hm_omega` (hi),
`if_sara`/`im_nicola` (it), `jf_alpha`/`jm_kumo` (ja), `zf_xiaobei`/`zm_yunjian`
(zh) (see `vendor/README-kokoro.md`). Portuguese/Spanish/French/Italian are the
best-supported after English; hi is usable; ja/zh quality is limited because
eSpeak G2P (not misaki) feeds the model. pt-BR synthesis verified in headless
Chromium (audio produced); listen on real hardware for quality.

**Embedded WASM voice (no server at all).** Switch provider to **"Embedded WASM
voice — Kokoro-82M in your browser"**. **Kokoro-82M** (Apache-2.0, ~82M params,
24 kHz, quality above eSpeak; English) runs entirely in an extension **offscreen
document** using **ONNX Runtime Web**; accelerator `embeddedBackend`:
**`auto`** (WebGPU if `navigator.gpu` + adapter, **fall back to CPU/WASM**),
**`webgpu`** (prefer WebGPU + CPU fallback), **`wasm`** (CPU only). Both
session-init **and** inference errors on WebGPU retry on CPU. Kokoro `dtype`
**fp32** on WebGPU / **q8** on CPU. What makes it truly embedded:

- **All code shipped inside `clone/vendor/`**: `kokoro.bundle.js` (kokoro-js +
  transformers.js + phonemizer incl. eSpeak-NG WASM + ORT JS) + ORT
  `ort-wasm-simd-threaded.{mjs,wasm}` + `.jsep.*`; `env.wasmPaths` →
  `chrome.runtime.getURL("vendor/ort/")`. **No CDN, no remote code** (Chrome
  MV3 policy safe); CSP `script-src 'self' 'wasm-unsafe-eval'`.
- **Only *data* fetched once**: Kokoro ONNX model + voice embeddings from
  Hugging Face `onnx-community/Kokoro-82M-v1.0-ONNX`, `dtype` q8/fp32, cached
  in `CacheStorage`; then **works offline**. Or ship `vendor/kokoro-model/` +
  `env.allowRemoteModels=false` (what `scripts/package.py --bake-models` does).
- Chrome needs permission **`offscreen`**. Highlighting uses my per-word
  estimator (Kokoro doesn't emit word timings) scaled to actual audio length.
- Voices `af_heart, af_bella, af_sarah, af_sky, af_nicole, am_adam, am_michael,
  am_onyx, bf_emma, bf_isabella, bm_george, bm_lewis, pf_dora, pm_alex,
  pm_santa, ef_dora, ff_siwis, hf_alpha, if_sara, jf_alpha, zf_xiaobei, ...`.
  Speed applied client-side.
- **Multi-threading** (`embeddedThreads`): CPU/WASM `numThreads`; **0 = use all
  cores**, N caps; needs `crossOriginIsolated` (manifest COOP/COEP
  `credentialless` + `same-origin`, verified `true`); ORT + Chrome **fall back
  to single-thread** otherwise; `numThreads` read at session creation; `reset`.
  On a 4-core Pi, measured only modest gain. (CPU-threads don't accelerate
  WebGPU.) 
- **Honesty + scope**: verified in Chromium 156 on Pi 400 — Kokoro synthesis +
  reading + highlighting + favorites + prefetch all work from extension-local
  WASM; **`navigator.gpu=false` here so WebGPU wasn't run; CPU/WASM fallback
  verified; WebGPU needs your PC.** **Speed is hardware-bound**: ~38 s per short
  sentence on a **Raspberry Pi 400** (`q8`, WASM); ~fast on PC; kokoro-js is
  English-only by default but my patches route other voices to their eSpeak
  language (no single Kokoro voice is bilingual pt-BR+EN; see
  `docs/WASM-EMBEDDED-VOICES.md`).
  Prefetch-ahead helps only if synthesis ≥ playback. Lighter weak-hardware
  options: **espeak-ng WASM**, **Piper-WASM**. **Rebuild + re-patch**:
  `npx esbuild kokoro-embed-entry.js --bundle --format=esm --conditions=browser
  --alias:kokoro-js=...kokoro.web.patched.js`; ship ORT `1.22`
  `ort-wasm-simd-threaded*`; **re-apply my ORT `Re`/`Ke` patches + `tfEnv`
  export** (see `vendor/README-kokoro.md`, which documents why my vendored
  Kokoro can't `import(blob:)` under Chrome MV3 CSP + can't fall back to CDN;
  verified Chromium rejects `'blob:'` in `script-src` + `'blob:'` isn't
  needed). **My ORT forces extension-local `ort-wasm-simd-threaded.jsep.*`.**

**Or self-host a server** — switch provider to **Self-hosted** and point it at
your own TTS server:

- run `server/server.py` here (see **`server/README.md`**) with `espeak-ng`
  (works on a **Raspberry Pi 400**) or `piper`, or
- run any **OpenAI-compatible** TTS (`POST /v1/audio/speech`) — Kokoro, Piper,
  XTTS, Silero, etc. on your real PC.

Provider URL, model, voice, API key, and style (`openai`/`simple`) are
configurable. `server.py` also returns `x-speech-marks` word timings.

## Install (load unpacked)

1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `clone/` folder.
3. (optional) `chrome://extensions/shortcuts` to rebind keys.
4. Options → choose provider/voice/speed; (for self-hosted) start `server.py`.

No build step. No bundler. No dependencies. Plain Manifest V3.

## Architecture (made to hack on)

```
clone/
  manifest.json
  src/background.js   MV3 service worker: commands, context menus, site state, relay
  src/content.js      reading engine + word model + timing + highlight + side player (classic script)
  src/content.css     namespaced styles
  src/shared.js       settings schema + storage (for background/popup/options)
  popup/              quick controls + per-site toggle
  options/            full settings
  server/server.py    self-hosted TTS (OpenAI-compatible + /tts, CORS, x-speech-marks)
  icons/
```

### Reading engine pipeline

`pickRoot → collectTextNodes (skip noise/hidden) → wrap words in spans →
buildSentences → per-sentence synthesize (queue + prefetch next) →
audio.duration + per-word weighted estimator (or speechMarks) → rAF sync
highlight + auto-scroll → advance → restore DOM.`

### TTS provider interface (`content.js → synthesize()`)

```js
// returns { blob, marks? }  marks: [{type:'word',startTime,endTime,start,end,value}]
// selfhosted POST {base}/v1/audio/speech  {model,input,voice,response_format:'wav',speed:1}
//   or POST {base}/tts  {text,voice,model,speed:1}
// voices: GET {base}/v1/audio/voices | GET {base}/voices
```
Swap in any provider by editing `synthesize()` — e.g. **chrome.tts**, an
OpenAI-compatible server, or a **WASM/ONNX in-browser model**.

### Settings (`chrome.storage.local`, see `src/shared.js`)

provider, voice, model, serverUrl, apiKey, selfHostedStyle, speed, minSpeed,
maxSpeed, speedStep, autoSpeedUp, autoSpeedMax, highlight(+word/sentence/color/
bg), autoScroll, dyslexicFont, rewindSeconds, forwardSeconds, showSidePlayer,
showPlayButtons, panelPos, panelCollapsed, enabled, siteDefault, siteRules, ...

### Commands (`chrome.commands`, relayed to content)

start-reading, stop-reading, start-reading-selection, toggle-reading,
toggle-site, toggle-play, rewind, forward, prev-sentence, next-sentence,
speed-up, speed-down.

## Debug

`window.SpeechClone` on the **content-script world** (DevTools → Console → pick
this extension's content script context): `start()`, `readSelection()`, `stop()`,
`togglePlay()`, `setSpeed(x)`, `state()`. (Content scripts are isolated; page
scripts can't see it.)

## Extending

- **New TTS provider**: implement `synthesize()`.
- **Better timing**: return `marks` / `speechMarks`.
- **Better reading order**: edit `pickRoot` / `collectTextNodes`.
- **Overlay highlight**: swap span-class highlight for shadow-DOM rects.
