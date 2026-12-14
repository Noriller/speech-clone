import { DEFAULTS, getSettings, normalizeFavoriteProviders } from "../src/shared.js";

const $ = (id) => document.getElementById(id);
const NUMS = ["speed","minSpeed","maxSpeed","speedStep","autoSpeedMax","rewindSeconds","forwardSeconds","prefetchCount","prefetchParallelism","embeddedThreads"];
const TEXTS = ["voice","model","supertonicModelBase","serverUrl","apiKey"];
const STRINGS = ["provider","selfHostedStyle","embeddedBackend","supertonicLang"];

async function load() {
  const s = await getSettings();
  // checks
  for (const id of ["autoSpeedUp","highlight","highlightWord","highlightSentence","clickToListen","hoverToListen","autoScroll","dyslexicFont","showSidePlayer","showPlayButtons","enabled","siteDefault","debugEnabled","debugOnPlayer","showOnlyFavoriteVoices"]) {
    const el = $(id); if (el) el.checked = !!s[id];
  }
  for (const id of NUMS) { const el = $(id); if (el) el.value = s[id]; }
  { const el=$("maxConsecutiveFailures"); if (el) el.value = s.maxConsecutiveFailures ?? 3; }
  { const el=$("supertonicSteps"); if (el) el.value = s.supertonicSteps ?? 8; }
  { const el=$("autoSpeedUpEvery"); if (el) el.value = s.autoSpeedUpEvery ?? 0; }
  { const el=$("prefetchBack"); if(el) el.value = s.prefetchBack == null ? "" : s.prefetchBack; }
  { const el=$("highlightProfile"); if (el) el.value = String(s.highlightProfile ?? 0); }
  for (const id of TEXTS) { const el = $(id); if (el) el.value = s[id] ?? ""; }
  for (const id of STRINGS) { const el = $(id); if (el) el.value = s[id] ?? ""; }
  loadHighlightProfiles(s.highlightProfiles);
  renderSiteRules(s.siteRules || {});
  toggleSelfHosted(); toggleProviderExtras(); toggleDebug();
  renderVoiceList();
  renderSourceList();
}

const SUPERTONIC_LANGS = ["en","ko","ja","ar","bg","cs","da","de","el","es","et","fi","fr","hi","hr","hu","id","it","lt","lv","nl","pl","pt","pt-br","ro","ru","sk","sl","sv","tr","uk","vi","na"];
function fillSupertonicLangs() {
  const sel=$("supertonicLang"); if(!sel||sel.options.length) return;
  for (const l of SUPERTONIC_LANGS) { const o=document.createElement("option"); o.value=l; o.textContent=l; sel.appendChild(o); }
}
function toggleSelfHosted() { $("selfhosted").style.display = $("provider").value === "selfhosted" ? "" : "none"; }
function toggleProviderExtras() { fillSupertonicLangs(); const w=$("supertonicLangWrap"); if(w) w.style.display = $("provider").value==="supertonic" ? "" : "none"; }
function toggleDebug() { const on=!!$("debugEnabled")?.checked; const c=$("debugContents"); if(c)c.hidden=!on; const p=$("debugOnPlayer"); if(p)p.disabled=!on; }

async function persist(key, value) { await chrome.storage.local.set({ [key]: value }); }
function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

function renderSiteRules(rules) {
  const box = $("siteRules");
  box.innerHTML = "";
  const entries = Object.entries(rules);
  if (!entries.length) { box.innerHTML = '<span class="muted">No per-site overrides yet.</span>'; return; }
  for (const [host, on] of entries.sort()) {
    const row = document.createElement("div");
    row.className = "site-rule";
    row.innerHTML = `<span>${escapeHtml(host)}</span><span></span>`;
    const btn = document.createElement("button");
    btn.textContent = on ? "enabled" : "disabled";
    btn.onclick = async () => { rules[host] = !on; await persist("siteRules", rules); renderSiteRules(rules); };
    const rm = document.createElement("button");
    rm.textContent = "remove"; rm.style.marginLeft = "6px";
    rm.onclick = async () => { delete rules[host]; await persist("siteRules", rules); renderSiteRules(rules); };
    row.children[1].appendChild(btn); row.children[1].appendChild(rm);
    box.appendChild(row);
  }
}
function escapeHtml(s) { return s.replace(/[&<>"]/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;" }[c])); }

// ---- favorites ---------------------------------------------------------
function voiceKey(provider, voice) { return `${provider || "browser"}:${voice || ""}`; }

async function renderFavorites() {
  const s = await getSettings();
  const favs = Array.isArray(s.favoriteVoices) ? s.favoriteVoices : [];
  const box = $("favorites");
  if (!box) return;
  box.innerHTML = "";
  if (!favs.length) { box.innerHTML = '<span class="muted">No favorites yet. Star a voice in the list below.</span>'; return; }
  favs.forEach((f, i) => {
    const row = document.createElement("div"); row.className = "site-rule";
    const left = document.createElement("span");
    left.textContent = `${f.provider || "browser"} · ${f.voice || "System default"}`;
    const right = document.createElement("span");
    right.className = "fav-actions";
    const label = document.createElement("input");
    label.type = "text"; label.className = "fav-label"; label.placeholder = "custom name…";
    label.value = f.label && f.label !== f.voice ? f.label : "";
    label.title = "Custom name for this favorite, e.g. “kokoro - good for short story”";
    label.addEventListener("change", async () => {
      const cur = (await getSettings()).favoriteVoices || [];
      cur[i] = { ...cur[i], label: label.value.trim() };
      await persist("favoriteVoices", cur); renderFavorites();
    });
    const rm = document.createElement("button"); rm.textContent = "remove";
    rm.onclick = async () => { const cur = [...favs]; cur.splice(i, 1); await persist("favoriteVoices", cur); renderFavorites(); };
    right.appendChild(label); right.appendChild(rm); row.appendChild(left); row.appendChild(right); box.appendChild(row);
  });
}

$("addFavorite").addEventListener("click", async () => {
  const s = await getSettings();
  const provider = s.provider || "browser";
  const voice = s.voice || (provider === "embedded" ? "af_heart" : "");
  const favs = Array.isArray(s.favoriteVoices) ? s.favoriteVoices.slice() : [];
  const k = voiceKey(provider, voice);
  if (!favs.some((f) => voiceKey(f.provider, f.voice) === k)) favs.push({ provider, voice, label: "" });
  await persist("favoriteVoices", favs); renderFavorites();
});
$("clearFavorites").addEventListener("click", async () => { await persist("favoriteVoices", []); renderFavorites(); });

renderFavorites();

// ---- highlight profiles -------------------------------------------------
const DEFAULT_PROFILES = [{ word: "#ffe066", sentence: "#ffe066" }, { word: "#7dd3fc", sentence: "#f472b6" }];
let highlightProfiles = DEFAULT_PROFILES.map((p) => ({ ...p }));
function hexToRgba(color, alpha) {
  let c = String(color || "").trim().replace(/^#/, "");
  if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}$/i.test(c)) return `rgba(255,224,102,${alpha})`;
  const n = parseInt(c, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
function loadHighlightProfiles(list) {
  highlightProfiles = [0, 1].map((i) => ({
    word: list?.[i]?.word || DEFAULT_PROFILES[i].word,
    sentence: list?.[i]?.sentence || DEFAULT_PROFILES[i].sentence,
  }));
  for (let i = 0; i < 2; i++) {
    const w = $("hlWord" + i), s = $("hlSentence" + i);
    if (w) w.value = highlightProfiles[i].word;
    if (s) s.value = highlightProfiles[i].sentence;
  }
  updateHighlightPreviews();
}
function contrastInk(color) {
  let c = String(color || "").trim().replace(/^#/, "");
  if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}$/i.test(c)) return "#111111";
  const n = parseInt(c, 16);
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
  return lum > 0.4 ? "#111111" : "#ffffff";
}
function updateHighlightPreviews() {
  for (let i = 0; i < 2; i++) {
    const box = $("hlPreview" + i); if (!box) continue;
    box.style.setProperty("--p-word", highlightProfiles[i].word);
    box.style.setProperty("--p-word-ink", contrastInk(highlightProfiles[i].word));
    box.style.setProperty("--p-sentence", hexToRgba(highlightProfiles[i].sentence, 0.35));
  }
}
async function persistProfiles() { await persist("highlightProfiles", highlightProfiles); }
for (let i = 0; i < 2; i++) {
  $("hlWord" + i).addEventListener("input", () => { highlightProfiles[i].word = $("hlWord" + i).value; updateHighlightPreviews(); });
  $("hlWord" + i).addEventListener("change", persistProfiles);
  $("hlSentence" + i).addEventListener("input", () => { highlightProfiles[i].sentence = $("hlSentence" + i).value; updateHighlightPreviews(); });
  $("hlSentence" + i).addEventListener("change", persistProfiles);
}
$("highlightProfile").addEventListener("change", () => persist("highlightProfile", Number($("highlightProfile").value)));

// ---- voice list (click name = use, click star = favorite) ---------------
const KOKORO_FALLBACK = ["af_heart","af_bella","af_sarah","af_sky","af_nicole","am_adam","am_michael","am_onyx","bf_emma","bf_isabella","bm_george","bm_lewis","pf_dora","pm_alex","pm_santa","ef_dora","em_alex","ff_siwis","hf_alpha","hm_omega","if_sara","im_nicola","jf_alpha","jm_kumo","zf_xiaobei","zm_yunjian"];
const SUPERTONIC_FALLBACK = ["M1","M2","M3","M4","M5","F1","F2","F3","F4","F5"];
async function voicesForProvider(provider) {
  if (provider === "browser") return (window.speechSynthesis?.getVoices() || []).map((v) => ({ voice: v.name, label: `${v.name} (${v.lang})` }));
  if (provider === "embedded") {
    try { const r = await withTimeout(chrome.runtime.sendMessage({ type: "sc-embedded-voices", target: "background" }), 6000, null); if (r?.ok && r.voices?.length) return r.voices.map((v) => ({ voice: v, label: v })); } catch {}
    return KOKORO_FALLBACK.map((v) => ({ voice: v, label: v }));
  }
  if (provider === "supertonic") {
    try { const r = await withTimeout(chrome.runtime.sendMessage({ type: "sc-supertonic-voices", target: "background" }), 6000, null); if (r?.ok && r.voices?.length) return r.voices.map((v) => ({ voice: v, label: v })); } catch {}
    return SUPERTONIC_FALLBACK.map((v) => ({ voice: v, label: v }));
  }
  const s = await getSettings();
  const base = String(s.serverUrl || "").replace(/\/+$/, "");
  if (!base) return [];
  for (const path of ["/v1/audio/voices", "/voices"]) {
    try {
      const r = await fetch(base + path, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) continue;
      const j = await r.json();
      const arr = Array.isArray(j) ? j : (j.voices || j.data || []);
      return arr.map((v) => typeof v === "string" ? v : (v.id || v.name || v.voice)).filter(Boolean).map((v) => ({ voice: v, label: v }));
    } catch {}
  }
  return [];
}
const PROVIDERS = ["browser", "embedded", "supertonic", "selfhosted"];
const PROVIDER_LABELS = { browser: "Browser", embedded: "Kokoro", supertonic: "Supertonic", selfhosted: "Server" };
function providerLabel(p) { return PROVIDER_LABELS[p || "browser"] || p || "browser"; }

async function renderSourceList() {
  const box = $("sourceList"); if (!box) return;
  const s = await getSettings();
  const entries = normalizeFavoriteProviders(s.favoriteProviders);
  box.innerHTML = "";
  for (const p of PROVIDERS) {
    const entry = entries.find((e) => e.provider === p);
    const row = document.createElement("div"); row.className = "site-rule";
    const name = document.createElement("span"); name.textContent = providerLabel(p);
    const right = document.createElement("span"); right.className = "fav-actions";
    const label = document.createElement("input");
    label.type = "text"; label.className = "fav-label"; label.placeholder = "custom name…";
    label.value = entry?.label || ""; label.disabled = !entry;
    label.title = "Custom name for this source, e.g. “supertonic - good for pt”";
    label.addEventListener("change", async () => {
      const cur = normalizeFavoriteProviders((await getSettings()).favoriteProviders);
      const i = cur.findIndex((e) => e.provider === p);
      if (i >= 0) { cur[i].label = label.value.trim(); await persist("favoriteProviders", cur); renderSourceList(); }
    });
    const star = document.createElement("button"); star.type = "button";
    star.textContent = entry ? "★" : "☆";
    star.title = entry ? "Remove source from favorites" : "Favorite this source";
    star.onclick = async () => {
      const cur = normalizeFavoriteProviders((await getSettings()).favoriteProviders);
      const i = cur.findIndex((e) => e.provider === p);
      if (i >= 0) cur.splice(i, 1); else cur.push({ provider: p, label: "" });
      await persist("favoriteProviders", cur);
      renderSourceList(); renderVoiceList();
    };
    right.append(label, star); row.append(name, right); box.appendChild(row);
  }
}

function voiceRow(provider, voice, label, favoriteKeys, s) {
  const row = document.createElement("div"); row.className = "voice-row";
  const star = document.createElement("button"); star.type = "button";
  const on = favoriteKeys.has(voiceKey(provider, voice));
  star.textContent = on ? "★" : "☆"; star.title = on ? "Remove from favorites" : "Add to favorites";
  star.onclick = async () => {
    const cur = (await getSettings()).favoriteVoices || [];
    const k = voiceKey(provider, voice);
    const i = cur.findIndex((f) => voiceKey(f.provider, f.voice) === k);
    if (i >= 0) cur.splice(i, 1); else cur.push({ provider, voice, label: "" });
    await persist("favoriteVoices", cur);
    renderFavorites(); renderSourceList(); renderVoiceList();
  };
  const name = document.createElement("button"); name.type = "button"; name.className = "voice-name";
  name.textContent = label || voice || "default"; name.title = "Use this voice";
  name.onclick = async () => { $("voice").value = voice; await persist("voice", voice); await persist("provider", provider); renderVoiceList(); };
  const use = document.createElement("span"); use.className = "muted";
  use.textContent = s.voice === voice && (s.provider || "browser") === provider ? "current" : "";
  row.append(star, name, use);
  return row;
}

async function renderVoiceList() {
  const box = $("voiceList"); if (!box) return;
  const status = $("voiceStatus"); if (status) status.textContent = "loading…";
  const s = await getSettings();
  const favoriteKeys = new Set((s.favoriteVoices || []).map((f) => voiceKey(f.provider, f.voice)));
  const onlyFavs = !!$("showOnlyFavoriteVoices")?.checked;
  const provider = $("provider").value;
  box.innerHTML = "";
  if (onlyFavs) {
    // Favorites from every source, plus every voice of starred sources.
    let count = 0;
    for (const prov of PROVIDERS) {
      const favVoices = (s.favoriteVoices || []).filter((f) => (f.provider || "browser") === prov);
      const isFavSource = (s.favoriteProviders || []).includes(prov);
      const map = new Map();
      for (const f of favVoices) map.set(f.voice || "", f.label || f.voice || "System default");
      if (isFavSource) {
        try { for (const v of await voicesForProvider(prov)) if (!map.has(v.voice)) map.set(v.voice, v.label || v.voice); } catch {}
      }
      if (!map.size) continue;
      const head = document.createElement("div"); head.className = "voice-group";
      head.textContent = `${isFavSource ? "★ " : ""}${providerLabel(prov)}`;
      box.appendChild(head);
      for (const [voice, label] of map) { box.appendChild(voiceRow(prov, voice, label, favoriteKeys, s)); count++; }
    }
    if (!count) box.innerHTML = '<span class="muted">No favorites yet. Star a voice or a source.</span>';
    if (status) status.textContent = `${count} favorite${count === 1 ? "" : "s"}`;
    return;
  }
  const list = await voicesForProvider(provider);
  if (status) status.textContent = `${list.length} voice${list.length === 1 ? "" : "s"}`;
  if (!list.length) { box.innerHTML = '<span class="muted">No voices found for this provider.</span>'; return; }
  for (const v of list) box.appendChild(voiceRow(provider, v.voice, v.label, favoriteKeys, s));
}
$("refreshVoices").addEventListener("click", renderVoiceList);
$("showOnlyFavoriteVoices").addEventListener("change", async () => { await persist("showOnlyFavoriteVoices", $("showOnlyFavoriteVoices").checked); renderVoiceList(); });

// wire listeners
$("provider").addEventListener("change", async () => { await persist("provider", $("provider").value); toggleSelfHosted(); toggleProviderExtras(); renderVoiceList(); });
for (const id of ["autoSpeedUp","highlight","highlightWord","highlightSentence","clickToListen","hoverToListen","autoScroll","dyslexicFont","showSidePlayer","showPlayButtons","enabled","siteDefault"]) {
  $(id).addEventListener("change", async () => persist(id, $(id).checked));
}
$("debugEnabled").addEventListener("change", async () => { await persist("debugEnabled", $("debugEnabled").checked); toggleDebug(); if($("debugEnabled").checked) refreshDebug(); });
$("debugOnPlayer").addEventListener("change", async () => persist("debugOnPlayer", $("debugOnPlayer").checked));
for (const id of NUMS) { $(id).addEventListener("change", async () => persist(id, parseFloat($(id).value))); }
$("autoSpeedUpEvery").addEventListener("change", async () => {
  const n = Math.max(0, Math.floor(Number($("autoSpeedUpEvery").value) || 0));
  $("autoSpeedUpEvery").value = n;
  await persist("autoSpeedUpEvery", n);
});
$("supertonicSteps").addEventListener("change", async () => {
  const raw = Number($("supertonicSteps").value);
  const n = Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.floor(raw)) : 8;
  $("supertonicSteps").value = n;
  await persist("supertonicSteps", n);
});
$("maxConsecutiveFailures").addEventListener("change", async () => {
  const raw = Number($("maxConsecutiveFailures").value);
  const n = Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 3;
  $("maxConsecutiveFailures").value = n;
  await persist("maxConsecutiveFailures", n);
});
// prefetchBack: blank = match forward, 0 = discard past, N = keep N
$("prefetchBack").addEventListener("change", async () => {
  const raw = ($("prefetchBack").value ?? "").toString().trim();
  if (raw === "") { await persist("prefetchBack", null); return; }
  const n = parseInt(raw, 10);
  await persist("prefetchBack", Number.isFinite(n) ? Math.max(0, n) : null);
});
for (const id of TEXTS) { $(id).addEventListener("change", async () => persist(id, $(id).value)); }
for (const id of STRINGS) { $(id).addEventListener("change", async () => persist(id, $(id).value)); }

// ---- debug / buffering pipeline ---------------------------------------
let lastDebugSnapshot = null;
let lastGoodDebugSnapshot = null;
let lastContentTabId = null;
let lastPipelineSignature = "";
let lastPipelineEmpty = false;
let lastEventsSignature = "";
let lastSummaryText = "";
let lastNextText = "";
let lastOutputJson = "";
const PIPE_ICONS = { playing:"▶", "current-paused":"⏸", ready:"✓", played:"✔", rendering:"⟳", queued:"Q", pending:"·", failed:"✕", pruned:"⌫", cleared:"⌫", current:"▶" };
const PIPE_CLASS = { playing:"playing", "current-paused":"current-paused", ready:"ready", played:"played", rendering:"rendering", queued:"queued", pending:"pending", failed:"failed", pruned:"pruned", cleared:"pruned" };

function isDebugContentUrl(url) {
  if (!url) return false;
  try { if (String(url).startsWith(chrome.runtime.getURL(""))) return false; } catch {}
  return /^(https?:|file:|ftp:)/i.test(String(url));
}
function rememberContentTab(tab) { if (tab?.id && isDebugContentUrl(tab.url)) lastContentTabId = tab.id; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function findDebugTab() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = (activeTabs && activeTabs[0]) || {};
  rememberContentTab(active);
  if (active.id && isDebugContentUrl(active.url)) return active;
  if (lastContentTabId) { try { const t = await chrome.tabs.get(lastContentTabId); if (isDebugContentUrl(t.url)) return t; } catch {} }
  const all = await chrome.tabs.query({});
  const pool = all.filter((t) => t.id && isDebugContentUrl(t.url) && t.id !== active.id);
  pool.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const currentWindow = all.filter((t) => t.id && isDebugContentUrl(t.url) && t.windowId === active.windowId).sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0));
  return currentWindow[0] || pool[0] || active;
}

async function requestTabDebug(tabId) {
  return await new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { type: "sc-get-debug" }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) resolve({ resp: null, error: err.message || String(err) });
        else resolve({ resp: resp || null, error: resp ? "" : "No response from content script" });
      });
    } catch (e) { resolve({ resp: null, error: e?.message || String(e) }); }
  });
}

async function injectContentAndCss(tabId) {
  if (!chrome.scripting) throw new Error("chrome.scripting unavailable");
  try { await chrome.scripting.insertCSS({ target: { tabId }, files: ["src/content.css"] }); } catch {}
  await chrome.scripting.executeScript({ target: { tabId }, files: ["src/content.js"] });
}

async function readActiveTabDebug() {
  try {
    const tab = await findDebugTab();
    if (!tab || !tab.id) return { ok: false, error: "No reading tab found. Open a normal web page; Options itself has no SpeechClone content script." };
    const tabUrl = tab.url || ""; const tabId = tab.id; const tabTitle = tab.title || "";
    const base = { tabUrl, tabId, tabTitle };
    if (!isDebugContentUrl(tabUrl)) return { ok: false, error: "Active tab cannot host SpeechClone (chrome://, extension, or store page). Open a normal web page.", ...base };
    let { resp, error } = await requestTabDebug(tabId);
    const noReceiver = /Could not establish connection|Receiving end does not exist|No response from content script/i.test(error || "");
    if (!resp && noReceiver) {
      try { await injectContentAndCss(tabId); await sleep(300); ({ resp, error } = await requestTabDebug(tabId)); }
      catch (e) { return { ok: false, error: `Content script unavailable; injection failed: ${e?.message || String(e)}. Reload extension + page; check file access / unsupported page.`, ...base }; }
    }
    if (!resp) return { ok: false, error: error || "No response from content script. Reload extension + page; verify this site can host content scripts.", ...base };
    return { ...resp, ...base, ok: resp.ok !== false };
  } catch (e) { return { ok: false, error: e?.message || String(e) }; }
}

try { chrome.tabs.onActivated.addListener(async ({ tabId }) => { try { rememberContentTab(await chrome.tabs.get(tabId)); } catch {} }); } catch {}
try { chrome.tabs.onUpdated.addListener((tabId, _changes, tab) => rememberContentTab(tab)); } catch {}

let lastDebugStatus = "";
function debugStatus(text) { const value=text||""; if(value===lastDebugStatus)return; lastDebugStatus=value; const el=$("debugStatus"); if(el)el.textContent=value; }

function renderDebugSummary(s) {
  const box = $("debugSummary"); if (!box) return;
  const p = s.prefetch || {}; const c = s.statusCounts || {};
  const text = !s || s.ok === false ? (s?.error || "No diagnostic snapshot") : [
    `${s.reading ? (s.paused ? "paused" : "reading") : "idle"}`,
    `${s.engine || s.provider || "?"}`,
    `sentence ${s.currentSentence >= 0 ? s.currentSentence + 1 : 0}/${s.totalSentences || s.sentences || 0}`,
    `word ${s.currentWord >= 0 ? s.currentWord + 1 : 0}/${s.totalWords || 0}`,
    `speed ${Number(s.speed || 1).toFixed(2)}x`,
    `in stock ${p.inStockTotal || 0}`,
    `rendering ${p.renderingTotal || p.inFlightTotal || 0}`,
    `queued ${p.queuedTotal || 0}`,
    `ready ${p.readyTotal || 0}`,
    `played ${p.playedTotal || 0}`,
    `failed ${p.failedTotal || s.consecutiveFailures || 0}`,
    `target ahead ${p.targetForward || 0}`,
    `P=${p.prefetchParallelism || 1}`,
    `retain back ${p.retainedBack == null ? "" : p.retainedBack}`,
    `cache ${p.cacheKeys ? p.cacheKeys.join(",") : ""}`,
    c ? `statuses ${Object.entries(c).map(([k,v])=>`${k}:${v}`).join(" ")}` : "",
  ].filter(Boolean).join(" · ");
  if (box.textContent !== text) box.textContent = text;
  lastSummaryText = text;
}

function pipeDesired(p, total) {
  const status = p.status || p.metaStatus || "pending";
  const title = `#${p.index + 1}/${total} ${status}${p.metaStatus ? ` (${p.metaStatus})` : ""}\n` +
    `inCache=${!!p.inCache} inFlight=${!!p.inFlight}${p.audioBytes ? ` audio=${p.audioBytes}B` : ""}${p.synthesisMs != null ? ` synth=${p.synthesisMs}ms` : ""}` +
    `${p.scheduleLength ? ` words=${p.scheduleLength}` : ""}${p.audioDuration != null ? ` duration=${Number(p.audioDuration).toFixed(2)}s` : ""}` +
    `${p.error ? `\nerror=${p.error}` : ""}\n${p.preview || ""}`;
  return { status, title, cls:`pipe pipe-${PIPE_CLASS[status] || status || "pending"}`, icon:PIPE_ICONS[status] || "?", aria:`Sentence ${p.index + 1}: ${status}. ${p.preview || ""}` };
}

function renderPipeline(s) {
  const box = $("debugPipeline"); if (!box) return;
  const pipeline = Array.isArray(s?.pipeline) ? s.pipeline : [];
  const signature = JSON.stringify(pipeline); if (signature === lastPipelineSignature && lastPipelineEmpty === !pipeline.length) return;
  lastPipelineSignature = signature; lastPipelineEmpty = !pipeline.length;
  if (!pipeline.length) { box.replaceChildren(); const e = document.createElement("span"); e.className="muted"; e.textContent="No active reading pipeline."; box.appendChild(e); return; }
  let cells = [...box.querySelectorAll("button.pipe")];
  if (cells.length !== pipeline.length || box.querySelector("span.muted")) { box.replaceChildren(); cells=[]; }
  for (let i = 0; i < pipeline.length; i++) {
    const p = pipeline[i]; const d = pipeDesired(p, pipeline.length);
    let cell = cells[i];
    if (!cell) { cell = document.createElement("button"); cell.type="button"; box.appendChild(cell); cells[i]=cell; }
    if (cell.className !== d.cls) cell.className = d.cls;
    if (cell.textContent !== d.icon) cell.textContent = d.icon;
    if (cell.title !== d.title) cell.title = d.title;
    if (cell.getAttribute("aria-label") !== d.aria) cell.setAttribute("aria-label", d.aria);
  }
}

function renderDebugNext(s) {
  const box = $("debugNext"); if (!box) return;
  const p = s?.prefetch || {};
  const next = Array.isArray(p.nextPhrases) ? p.nextPhrases : [];
  const rendering = Array.isArray(p.currentlyRendering) ? p.currentlyRendering : [];
  const requested = Array.isArray(p.nextToRequest) ? p.nextToRequest : [];
  const queued = Array.isArray(p.queuedToRender) ? p.queuedToRender : [];
  let text;
  if (!s?.reading) text = "Start reading.";
  else if (!next.length && !rendering.length && !requested.length && !queued.length) text = "No upcoming phrases in current target.";
  else {
    const lines = [];
    if (p.schedulerBufferFull) lines.push("buffer target full");
    else if (p.schedulerToRequest > 0) lines.push(`scheduler can start ${p.schedulerToRequest}`); else lines.push("waiting for rendering slots / earlier phrases");
    if (queued.length) lines.push(`queued to render: ${queued.map(i=>`#${i+1}`).join(", ")}`);
    if (requested.length) lines.push(`can start now / next request indices: ${requested.map(i=>i+1).join(", ")}`);
    if (rendering.length) lines.push(`rendering: ${rendering.map(r=>`#${r.index+1}`).join(", ")}`);
    for (const n of next.slice(0, 12)) lines.push(`#${n.index + 1} ${n.status}${n.inCache ? " cached" : ""}${n.inFlight ? " in-flight" : ""}: ${n.preview || ""}`);
    text = lines.join("\n");
  }
  box.style.whiteSpace = "pre-line";
  if (box.textContent !== text) box.textContent = text;
  lastNextText = text;
}

function renderDebugEvents(s) {
  const box = $("debugEvents"); if (!box) return;
  if (s?.ok === false || !Array.isArray(s?.events)) return; // transient error / wrong tab: retain last rendered events
  const evs = s.events.slice(-35).reverse();
  const text = !evs.length ? "No events." : evs.map(e => `${e.at ? e.at.slice(11, 19) : ""} ${e.type || ""}${e.idx != null ? ` #${e.idx + 1}` : ""} ${e.msg || e.preview || e.error || ""}`.trim()).join("\n");
  const signature = JSON.stringify(evs); if (signature === lastEventsSignature) return;
  lastEventsSignature = signature; box.style.whiteSpace="pre-line";
  if (box.textContent === text) return;
  const scrollTop = box.scrollTop; box.textContent = text; box.scrollTop = scrollTop;
}

async function refreshDebug() {
  const snap = await readActiveTabDebug();
  lastDebugSnapshot = snap;
  const failed = snap?.ok === false;
  if (!failed) {
    lastGoodDebugSnapshot = snap;
    const rendered = JSON.stringify(snap, null, 2);
    const out = $("debugOutput"); if (out && lastOutputJson !== rendered) { out.textContent = rendered; lastOutputJson = rendered; }
    renderDebugSummary(snap); renderPipeline(snap); renderDebugNext(snap); renderDebugEvents(snap);
    debugStatus(`live · ${snap.tabUrl || snap.url || snap.tabTitle || "active reading tab"}`);
  } else {
    // Do not blank/flash a last good pipeline or recent-events view on a
    // transient error, wrong active tab, or content-script reconnect.
    debugStatus(`${snap.error || "unavailable"}${lastGoodDebugSnapshot ? " · showing last good snapshot" : ""}`);
    if (!lastGoodDebugSnapshot) { renderDebugSummary(snap); renderPipeline(snap); renderDebugNext(snap); renderDebugEvents(snap); }
  }
}

async function copyDebugReport(rawOnly = false) {
  const snap = lastDebugSnapshot || await readActiveTabDebug();
  lastDebugSnapshot = snap;
  const text = JSON.stringify(snap, null, 2);
  try { await navigator.clipboard.writeText(text); debugStatus("copied diagnostic report"); }
  catch {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); debugStatus("copied diagnostic report"); } catch { debugStatus("copy failed; raw JSON expanded"); const d=document.querySelector("#debugSection details"); if(d) d.open=true; }
    ta.remove();
  }
  if (!rawOnly) { /* one canonical safe report */ }
}

$("refreshDebug").addEventListener("click", refreshDebug);
$("copyDebug").addEventListener("click", () => copyDebugReport(false));
$("copyDebugRaw").addEventListener("click", () => copyDebugReport(true));
$("clearDebug").addEventListener("click", async () => {
  try { const tab = await findDebugTab(); if (tab?.id) chrome.tabs.sendMessage(tab.id,{type:"sc-clear-debug"},()=>void chrome.runtime.lastError); } catch {}
  await refreshDebug();
});
$("debugAuto").addEventListener("change", () => {});
setInterval(() => { if ($("debugAuto")?.checked && $("debugEnabled")?.checked) refreshDebug(); }, 1000);
if ($("debugEnabled")?.checked) refreshDebug();

// original test-server wiring preserved below
$("testServer").addEventListener("click", async () => {
  const base = ($("serverUrl").value || "").replace(/\/+$/, "");
  const out = $("testResult"); out.textContent = "testing...";
  const headers = $("apiKey").value ? { Authorization: `Bearer ${$("apiKey").value}` } : {};
  try {
    let voices = [];
    for (const p of ["/v1/audio/voices", "/voices", "/health"]) {
      try { const r = await fetch(base + p, { headers }); if (r.ok) { const j = await r.json().catch(() => null); if (j) voices = (Array.isArray(j) ? j : (j.voices || j.data || [])).map((v) => typeof v === "string" ? v : (v.id || v.name || v.voice)).filter(Boolean); } if (r.ok) break; } catch {}
    }
    // try a tiny synthesis
    const r = await fetch(`${base}/v1/audio/speech`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ model: $("model").value || "tts-1", input: "ok", voice: $("voice").value || "default", response_format: "wav" }) });
    out.textContent = r.ok ? `✓ connected (audio ${r.headers.get("content-type") || "?"})${voices.length ? `, ${voices.length} voices` : ""}` : `✗ server returned ${r.status}`;
  } catch (e) { out.textContent = `✗ ${e.message}`; }
});

load();
