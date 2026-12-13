// shared.js — settings schema + storage helpers. Used by background, popup, options.
// (content.js is a classic script and cannot `import`, so it reads chrome.storage
// directly with the same keys/defaults. Keep DEFAULTS in sync with content.js.)

export const DEFAULTS = {
  enabled: true,            // global on/off
  siteRules: {},            // { hostname: true|false } per-site override
  siteDefault: true,        // used when host has no explicit rule

  provider: "browser",      // "browser" | "embedded" | "supertonic" | "selfhosted"
  voice: "",                // browser voice name OR selfhosted voice id
  supertonicLang: "en",     // Supertonic `lang`; incl en, pt, es, fr, de...; `na`; per-sentence
  favoriteVoices: [],       // [{provider, voice, label?}] starred voices; quick toggle/cycle
  favoriteProviders: [],    // starred sources/providers, shown first + included in "only favorites"
  showOnlyFavoriteVoices: false, // voice pickers list favorites only
  model: "",                // selfhosted model id (provider-specific); Kokoro model for embedded
  supertonicModelBase: "",  // Supertonic-3 model base URL; blank = bundled MODEL_BASE
  supertonicSteps: 8,       // Supertonic denoise steps per chunk (positive integer; default 8)
  serverUrl: "http://localhost:5050", // selfhosted TTS server
  apiKey: "",               // optional bearer token for selfhosted server
  selfHostedStyle: "openai",// "openai" (/v1/audio/speech) | "simple" (/tts)

  speed: 1.0,               // playback speed 0.25..5
  minSpeed: 0.25,
  maxSpeed: 5.0,
  speedStep: 0.05,
  autoSpeedUp: false,       // auto increase speed as you listen
  autoSpeedUpEvery: 0,      // 0 = adaptive word-based; N = +speedStep after every N played sentences
  autoSpeedMax: 5.0,

  highlight: true,          // master highlight switch
  highlightWord: true,      // highlight current word
  highlightSentence: true,  // highlight current sentence
  highlightProfile: 0,      // active highlight profile (0|1)
  highlightProfiles: [      // 2 switchable profiles; sentence color is applied with alpha
    { word: "#ffe066", sentence: "#ffe066" },
    { word: "#7dd3fc", sentence: "#f472b6" },
  ],
  autoScroll: true,         // scroll current word into view
  dyslexicFont: false,

  rewindSeconds: 10,
  forwardSeconds: 10,

  prefetchCount: 1,         // X: preload next X parts; actual prefetch = X + ceil(X * speed), X >= 1
  prefetchParallelism: 1,   // P: max simultaneous in-flight synthesis for prefetch; P=1 sequential, P>1 parallel (ordered); default 1
  prefetchBack: null,       // B already-played sentences to keep; null = match forward; 0 = discard past
  maxConsecutiveFailures: 3,// stop reading after N failed sentences in a row (provider/CSP/model); don't silently skip whole doc
  clickToListen: true,      // click word/sentence/block to jump + read from there
  hoverToListen: true,      // hover shows sentence/word target + overlay; click to jump
  debugEnabled: false,      // Options diagnostic + per-sentence pipeline
  debugOnPlayer: false,     // also show rendering/queue pipeline on draggable player
  embeddedThreads: 0,       // embedded Kokoro WASM threads; 0 = use all cores, N = cap
  embeddedBackend: "auto",  // embedded Kokoro accelerator; "auto"|"webgpu"|"wasm"; WebGPU falls back to CPU (WASM); CPU-only threads above apply

  showSidePlayer: true,     // show draggable side player
  showPlayButtons: true,    // inject per-block play buttons
  panelPos: null,           // {left, top} persisted
  panelCollapsed: false,
};

export async function getSettings() {
  const got = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...got };
}

export async function setSetting(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export function hostKey(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}

// Favorite sources are stored as [{provider, label}]; older builds stored plain
// provider strings, so normalize both shapes everywhere.
export function normalizeFavoriteProviders(list) {
  return (Array.isArray(list) ? list : [])
    .map((x) => typeof x === "string" ? { provider: x, label: "" } : { provider: x?.provider || "", label: x?.label || "" })
    .filter((x) => x.provider);
}

// Is SpeechClone active on this site?
export async function isSiteEnabled(url, settings) {
  const s = settings || (await getSettings());
  if (!s.enabled) return false;
  const host = hostKey(url);
  if (!host) return true; // e.g. about:blank / local files -> allow
  if (Object.prototype.hasOwnProperty.call(s.siteRules, host)) return !!s.siteRules[host];
  return !!s.siteDefault;
}

export async function toggleSite(url, settings) {
  const s = settings || (await getSettings());
  const host = hostKey(url);
  const rules = { ...(s.siteRules || {}) };
  const currently = Object.prototype.hasOwnProperty.call(rules, host)
    ? !!rules[host] : !!s.siteDefault;
  rules[host] = !currently;
  await chrome.storage.local.set({ siteRules: rules });
  return { host, enabled: rules[host] };
}
