/* offscreen.js — embedded WASM TTS (Kokoro-82M) in an offscreen document.
 *
 * Chrome MV3: extension pages may run WASM with `wasm-unsafe-eval`; offscreen
 * documents provide DOM APIs + CacheStorage + WASM in a hidden context. All
 * runtime-loaded things are *data* (model shards, voice embeddings, ORT wasm
 * shipped inside the extension); no remote *code* is loaded.
 */

function extUrl(p) { return chrome.runtime.getURL(p); }

// numThreads setting: number>=1, or 0/unset = use all cores. Returns a positive int.
async function readThreadsPref() {
  try { const v = (await chrome.storage.local.get({ embeddedThreads: 0 })).embeddedThreads; return v; } catch { return 0; }
}
let _threadsPref = 0;
function pickNumThreads() {
  const hw = (navigator.hardwareConcurrency || 4);
  const X = Number(_threadsPref) || 0;
  if (X <= 0) return hw;      // 0 / unset -> use all cores
  return Math.max(1, Math.min(hw, Math.floor(X)));
}

function arrayBufferToBase64(buf) {
  let binary = "";
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ---- live engine progress (rendered by the player panel) ---------------
let _lastProgress = { at: 0, text: "" };
function reportProgress(provider, text, force = false) {
  const now = Date.now();
  if (!force && text === _lastProgress.text && now - _lastProgress.at < 400) return;
  if (!force && now - _lastProgress.at < 120) return;      // throttle messages
  _lastProgress = { at: now, text };
  // Offscreen documents cannot use chrome.storage; the background relays this
  // to the reading tab's content script, which renders it in the player panel.
  try { chrome.runtime.sendMessage({ type: "sc-engine-progress", provider, text }).catch?.(() => {}); } catch {}
}
function finishProgress(provider) { reportProgress(provider, "", true); }
function shortFile(p) { const s = String(p || ""); return s.length > 34 ? "…" + s.slice(-33) : s; }

// ---------------- configure transformers.js + ONNX Runtime ----------------
async function configure() {
  // wait for kokoro.bundle.js (type=module) to evaluate
  try { _threadsPref = await readThreadsPref(); } catch { _threadsPref = 0; }
  for (let i = 0; i < 50 && !window.EmbeddedKokoro; i++) await new Promise((r) => setTimeout(r, 50));
  const K = window.EmbeddedKokoro;
  if (!K) throw new Error("EmbeddedKokoro bundle failed to load");
  const env = K.env;
  if (env) {
    // ship ONNX Runtime WASM inside the extension; no remote code.
    // kokoro-js `env.wasmPaths` -> ORT `wasmPaths` (string prefix; local .mjs/.wasm + .jsep.*)
    try { env.wasmPaths = extUrl("vendor/ort/"); } catch (e) { /* ignore */ }
    // transformers.js env knobs (model shards are *data*, cached; no remote code)
    const tf = K.tfEnv;
    if (tf) { try { tf.useBrowserCache = true; } catch {} }
    const wasmCfg = tf?.wasm;
    if (wasmCfg) { try { wasmCfg.numThreads = pickNumThreads(); } catch {} }
    if (!globalThis.crossOriginIsolated && wasmCfg) {
      try { wasmCfg.numThreads = 1; console.warn("[SpeechClone] not crossOriginIsolated -> numThreads=1"); } catch {}
    }
  }
  return K;
}

let KPromise = null;
function kokoro() { if (!KPromise) KPromise = configure(); return KPromise; }

// Re-apply WASM thread count; recreate Kokoro session so ORT re-inits.
async function applyThreads(value) {
  const K = await kokoro();
  _threadsPref = Number(value) || 0;
  try { if (K.tfEnv?.wasm) K.tfEnv.wasm.numThreads = pickNumThreads(); } catch {}
  try { if (typeof K.reset === "function") K.reset(); } catch {}
}

// ---- Supertonic-3 (ONNX; WASM + WebGPU + CPU; 31 langs; M1-M5/F1-F5) ----
let supertonicDevicePref = null;
let supertonicModelBase = null;
async function supertonicApi() {
  for (let i = 0; i < 50 && !window.EmbeddedSupertonic; i++) await new Promise((r) => setTimeout(r, 50));
  if (!window.EmbeddedSupertonic) throw new Error("Supertonic bundle failed to load");
  return window.EmbeddedSupertonic;
}

// ---- message routing for `supertonic` + `embedded` -----------
function supertonicTtsHandler(msg, sendResponse) {
  (async () => {
    const S = await supertonicApi();
    let devicePref = msg.devicePref || "auto";
    if (!msg.devicePref) { try { devicePref = (await chrome.storage.local.get({ embeddedBackend: "auto" })).embeddedBackend || "auto"; } catch {} }
    if (supertonicDevicePref !== null && supertonicDevicePref !== devicePref && typeof S.reset === "function") S.reset();   // backend change needs new ORT session
    supertonicDevicePref = devicePref;
    const requestedModelBase = String(msg.model || "");
    if (supertonicModelBase !== null && supertonicModelBase !== requestedModelBase && typeof S.reset === "function") S.reset();   // model base changed -> drop old sessions
    supertonicModelBase = requestedModelBase;
    let lang = String(msg.lang || "en").toLowerCase().replace(/_/g, "-");
    if (lang === "pt-br") lang = "pt"; // Supertonic has `pt`, not separate pt-BR
    let voice = msg.voice || "M1";
    const requestedSpeed = Number(msg.speed);
    const speed = Number.isFinite(requestedSpeed) && requestedSpeed > 0 ? requestedSpeed : 1.05;
    let numThreads = 0;
    try { numThreads = Number((await chrome.storage.local.get({ embeddedThreads: 0 })).embeddedThreads) || 0; } catch { numThreads = 0; }
    reportProgress("supertonic", "Starting Supertonic…", true);
    const { blob, sampleRate } = await S.synthesize(msg.text, {
      voice, lang, speed, devicePref, model: msg.model || undefined,
      steps: msg.steps,
      numThreads: Number.isFinite(numThreads) && numThreads > 0 ? Math.max(1, Math.floor(numThreads)) : undefined,
      onProgress: (text) => reportProgress("supertonic", text),
    });
    finishProgress("supertonic");
    const buf = await blob.arrayBuffer();
    sendResponse({ ok: true, b64: arrayBufferToBase64(buf), mime: blob.type || "audio/wav", sampleRate });
  })().catch((e) => { finishProgress("supertonic"); sendResponse({ ok: false, error: e?.message || String(e) }); });
}

try {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local") return;
    if (changes.embeddedThreads) {
      await applyThreads(changes.embeddedThreads.newValue ?? 0).catch(() => {});
      try { const S = await supertonicApi(); if (typeof S.reset === "function") S.reset(); } catch {}   // ORT thread count is fixed at session creation
      supertonicDevicePref = null;
    }
    if (changes.embeddedBackend) {
      try { const K = await kokoro(); if (typeof K.reset === "function") K.reset(); } catch {}   // recreate session for WASM <-> WebGPU
      try { const S = await supertonicApi(); if (typeof S.reset === "function") S.reset(); } catch {}
      supertonicDevicePref = null;
    }
  });
} catch {}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "sc-supertonic-tts") { supertonicTtsHandler(msg, sendResponse); return true; }
  if (msg.type === "sc-supertonic-debug") { supertonicApi().then((S) => S.debug ? S.debug() : { ok: false, error: "Supertonic debug unavailable" }).then((d) => sendResponse(d ?? { ok: false })).catch((e) => sendResponse({ ok: false, error: e?.message || String(e) })); return true; }
  if (msg.type === "sc-supertonic-voices") { supertonicApi().then((S) => S.voices()).then((voices) => sendResponse({ ok: true, voices })).catch((e) => sendResponse({ ok: false, error: e?.message || String(e) })); return true; }
  if (msg.type === "sc-supertonic-languages") { supertonicApi().then((S) => S.languages()).then((languages) => sendResponse({ ok: true, languages })).catch((e) => sendResponse({ ok: false, error: e?.message || String(e) })); return true; }

  if (msg.type === "sc-embedded-tts") {
    (async () => {
      const K = await kokoro();
      let devicePref = msg.devicePref || "auto";
      if (!msg.devicePref) { try { devicePref = (await chrome.storage.local.get({ embeddedBackend: "auto" })).embeddedBackend || "auto"; } catch {} }
      const progress_callback = (p) => {
        if (!p || typeof p !== "object") return;
        const file = shortFile(p.file || p.name || "");
        if (p.status === "progress" && typeof p.progress === "number") reportProgress("embedded", `Downloading ${file} · ${Math.round(p.progress)}%`);
        else if (p.status === "download") reportProgress("embedded", `Downloading ${file}…`);
        else if (p.status === "initiate") reportProgress("embedded", `Fetching ${file}…`);
        else if (p.status === "done") reportProgress("embedded", `Loaded ${file}`);
      };
      reportProgress("embedded", "Loading Kokoro…", true);
      const { blob, sampleRate } = await K.synthesize(msg.text, {
        voice: msg.voice || "af_heart",
        speed: 1, // speed applied client-side by extension
        model: msg.model || undefined,
        dtype: msg.dtype || undefined,
        devicePref,
        progress_callback,
      });
      finishProgress("embedded");
      const buf = await blob.arrayBuffer();
      sendResponse({ ok: true, b64: arrayBufferToBase64(buf), mime: blob.type || "audio/wav", sampleRate });
    })().catch((e) => { finishProgress("embedded"); sendResponse({ ok: false, error: e?.message || String(e) }); });
    return true; // async
  }

  if (msg.type === "sc-embedded-voices") {
    (async () => {
      const K = await kokoro();
      let voices = [];
      try { voices = await K.voices(); } catch { voices = []; }
      sendResponse({ ok: true, voices });
    })().catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  return false;
});
