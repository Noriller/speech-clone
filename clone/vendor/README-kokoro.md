# Vendored Kokoro bundle — provenance + patches

`kokoro.bundle.js` is my rebuilt kokoro-js (kokoro-js@1.2.1) bundle exposing
`window.EmbeddedKokoro` + `KokoroTTS`, `env`, `tfEnv`, `reset`, `device`,
`synthesize`, `voices`, `setDevicePref`. ORT WASM shipped in `vendor/ort/`
(ONNX Runtime Web matching kokoro's transformers `1.22`).

## Two in-place patches applied to the esbuild output

Rebuilding with plain `npx esbuild ...` would LOSE them; re-apply:

1. **`Re` passthrough.** ORT `Re(url)` originally `fetch→blob→URL.createObjectURL`
   then `import(blobUrl)`. Chrome MV3 `script-src` **disallows `blob:`** (and
   Chromium rejects `'blob:'` in manifest CSP; `'self'` wouldn't cover `blob`
   anyway). Patched: `Re = async (e4) => e4`. 

2. **`Ke` explicit extension-local ORT.** ORT's `Ke(mjs,prefix,numThreads>1)`
   otherwise can `URL.createObjectURL` a `blob:`, or leave `mjs` `undefined`,
   or fall back to its baked-in `https://cdn.jsdelivr.net/npm/@huggingface/...`
   `ort-wasm-simd-threaded.jsep.mjs`. Patched caller `Ke(i2,a2,...)` to call
   ```js
   Ke(chrome.runtime.getURL("vendor/ort/ort-wasm-simd-threaded.jsep.mjs"),
      chrome.runtime.getURL("vendor/ort/"),
      t2 > 1)
   ```
   i.e. **force `ort-wasm-simd-threaded.jsep.{mjs,wasm}` + `.jsep.*` inside the
   extension; no CDN; no `blob`.** (`.jsep` = ONNX Runtime JSEP WASM+WebGPU
   backend; serves CPU + WebGPU.) 

3. **Kokoro-source patch** (on `kokoro.web.patched.js`, the kokoro-js
   `kokoro.web.js` we re-bundle FROM, not on the output): add
   `C as tfEnv` to kokoro's `export{...}` so my bundle can re-export kokoro's
   bundled `@huggingface/transformers`.`env`. 

CSP my clone sets: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`
plus `cross_origin_embedder_policy=credentialless`, `cross_origin_opener_policy=
same-origin`. 

## Reproduce
```bash
npx esbuild kokoro-embed-entry.js --bundle --format=esm --conditions=browser \
  --alias:kokoro-js=$PWD/kokoro.web.patched.js --outfile=kokoro-embed.bundle.js
# then apply patches (1)(2) above to output; copy kokoro-embed.bundle.js -> clone/vendor/kokoro.bundle.js
```
Model + voices download at runtime from HF; cached. `wasmPaths` normally set to
`chrome.runtime.getURL("vendor/ort/")`, but (2) hard-forces it. 
```
