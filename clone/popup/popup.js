import { getSettings, hostKey, normalizeFavoriteProviders } from "../src/shared.js";

const $ = (id) => document.getElementById(id);
const KOKORO_FALLBACK = ["af_heart","af_bella","af_sarah","af_sky","af_nicole","am_adam","am_michael","am_onyx","bf_emma","bf_isabella","bm_george","bm_lewis","pf_dora","pm_alex","pm_santa","ef_dora","em_alex","ff_siwis","hf_alpha","hm_omega","if_sara","im_nicola","jf_alpha","jm_kumo","zf_xiaobei","zm_yunjian"];
const SUPERTONIC_FALLBACK = ["M1","M2","M3","M4","M5","F1","F2","F3","F4","F5"];

let settings = null;
let currentTab = null;
let voicesLoading = false;

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function voiceKey(provider, voice) { return `${provider || "browser"}:${voice || ""}`; }
function favs() { return Array.isArray(settings?.favoriteVoices) ? settings.favoriteVoices : []; }
function favProviders() { return normalizeFavoriteProviders(settings?.favoriteProviders); }
const PROVIDER_LABELS = { browser: "Browser", embedded: "Kokoro", supertonic: "Supertonic", selfhosted: "Server" };
function providerLabel(p) { return PROVIDER_LABELS[p || "browser"] || p || "browser"; }
function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}
function isFavorite(provider, voice) { const k = voiceKey(provider, voice); return favs().some((f) => voiceKey(f.provider, f.voice) === k); }
function hexToRgba(color, alpha) {
  let c = String(color || "").trim().replace(/^#/, "");
  if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}$/i.test(c)) return `rgba(255,224,102,${alpha})`;
  const n = parseInt(c, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

// ---- voices ------------------------------------------------------------
async function listVoices(provider) {
  if (provider === "browser") {
    return (window.speechSynthesis?.getVoices() || []).map((v) => ({ voice: v.name, label: `${v.name} (${v.lang})` }));
  }
  if (provider === "embedded") {
    try {
      const r = await withTimeout(chrome.runtime.sendMessage({ type: "sc-embedded-voices", target: "background" }), 6000, null);
      if (r?.ok && r.voices?.length) return r.voices.map((v) => ({ voice: v, label: v }));
    } catch {}
    return KOKORO_FALLBACK.map((v) => ({ voice: v, label: v }));
  }
  if (provider === "supertonic") {
    try {
      const r = await withTimeout(chrome.runtime.sendMessage({ type: "sc-supertonic-voices", target: "background" }), 6000, null);
      if (r?.ok && r.voices?.length) return r.voices.map((v) => ({ voice: v, label: v }));
    } catch {}
    return SUPERTONIC_FALLBACK.map((v) => ({ voice: v, label: v }));
  }
  // selfhosted: ask the configured server (best effort, short timeout)
  const base = String(settings?.serverUrl || "").replace(/\/+$/, "");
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

async function populateVoiceSelect() {
  const provider = $("provider").value;
  const sel = $("voice");
  sel.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = ""; placeholder.textContent = "Loading voices…"; placeholder.disabled = true;
  sel.appendChild(placeholder);
  voicesLoading = true;
  const all = await listVoices(provider);
  voicesLoading = false;
  if ($("provider").value !== provider) return;   // superseded
  sel.innerHTML = "";
  const addOpt = (value, label, parent) => { const o = document.createElement("option"); o.value = value; o.textContent = label; (parent || sel).appendChild(o); return o; };
  const onlyFavs = !!$("favorites-only")?.checked;
  const allFavs = favs();
  if (allFavs.length) {
    const grp = document.createElement("optgroup"); grp.label = "★ Favorites (all sources)";
    for (const f of allFavs) {
      const display = f.label || `${providerLabel(f.provider)} · ${f.voice || "System default"}`;
      const o = addOpt(f.voice || "", `★ ${display}`, grp);
      o.dataset.provider = f.provider || "browser";
    }
    sel.appendChild(grp);
  }
  if (!onlyFavs) {
    const grp = document.createElement("optgroup"); grp.label = "All voices";
    const favVals = new Set(allFavs.filter((f) => (f.provider || "browser") === provider).map((f) => f.voice || ""));
    addOpt("", provider === "embedded" ? "af_heart (default)" : provider === "supertonic" ? "M1 (default)" : "Default", grp);
    for (const v of all) if (v.voice && !favVals.has(v.voice)) addOpt(v.voice, v.label || v.voice, grp);
    sel.appendChild(grp);
  } else if (!allFavs.length) {
    const o = addOpt("", "No favorites yet", null); o.disabled = true;
  }
  if (settings.voice && ![...sel.options].some((o) => o.value === settings.voice)) addOpt(settings.voice, settings.voice + " (saved)");
  sel.value = settings.voice || "";
  if (!sel.value && sel.options.length && !sel.options[0].disabled) sel.selectedIndex = 0;
  updateStar();
}

function updateProviderStar() {
  const star = $("provider-star");
  const on = favProviders().some((e) => e.provider === $("provider").value);
  star.textContent = on ? "★" : "☆";
  star.classList.toggle("on", on);
}
function renderProviderOptions() {
  const sel = $("provider");
  const entries = favProviders();
  for (const o of sel.options) {
    const entry = entries.find((e) => e.provider === o.value);
    o.textContent = entry ? "★ " + (entry.label || providerLabel(o.value)) : providerLabel(o.value);
  }
}

function updateStar() {
  const provider = $("provider").value;
  const voice = $("voice").value;
  const star = $("star");
  const on = isFavorite(provider, voice);
  star.textContent = on ? "★" : "☆";
  star.classList.toggle("on", on);
}

async function persistVoice() {
  const opt = $("voice").selectedOptions[0];
  if (opt?.dataset?.provider) $("provider").value = opt.dataset.provider;   // favorite from another source
  settings.provider = $("provider").value;
  settings.voice = $("voice").value;
  await chrome.storage.local.set({ provider: settings.provider, voice: settings.voice });
  updateStar();
}

// ---- highlight profiles ------------------------------------------------
function renderProfiles() {
  const box = $("profiles");
  if (!box) return;
  const list = Array.isArray(settings.highlightProfiles) ? settings.highlightProfiles : [];
  const active = Math.max(0, Math.min(list.length - 1, Math.floor(Number(settings.highlightProfile) || 0)));
  box.innerHTML = "";
  list.forEach((p, i) => {
    const b = document.createElement("button");
    b.className = "profile" + (i === active ? " active" : "");
    b.title = `Use highlight profile ${i === 0 ? "A" : i === 1 ? "B" : i + 1}`;
    const word = document.createElement("span"); word.className = "dot word"; word.style.background = p.word || "#ffe066";
    const sent = document.createElement("span"); sent.className = "dot sentence"; sent.style.background = hexToRgba(p.sentence || p.word, 0.35);
    const label = document.createElement("span"); label.textContent = i === 0 ? "A" : i === 1 ? "B" : String(i + 1);
    b.append(word, sent, label);
    b.onclick = async () => {
      settings.highlightProfile = i;
      await chrome.storage.local.set({ highlightProfile: i });
      renderProfiles();
    };
    box.appendChild(b);
  });
}

// ---- init --------------------------------------------------------------
async function init() {
  settings = await getSettings();
  currentTab = await activeTab();
  const host = currentTab ? hostKey(currentTab.url || "") : "";
  $("site-host").textContent = host;

  $("global-enabled").checked = !!settings.enabled;
  const rules = settings.siteRules || {};
  const siteOn = Object.prototype.hasOwnProperty.call(rules, host) ? !!rules[host] : !!settings.siteDefault;
  $("site-enabled").checked = siteOn && !!settings.enabled;

  $("provider").value = settings.provider || "browser";
  renderProviderOptions();
  updateProviderStar();
  $("favorites-only").checked = !!settings.showOnlyFavoriteVoices;
  $("auto-speed").checked = !!settings.autoSpeedUp;
  $("auto-every").value = Number(settings.autoSpeedUpEvery) || 0;
  $("speed").value = settings.speed;
  $("speed-val").textContent = `${Number(settings.speed).toFixed(2)}x`;
  renderProfiles();
  populateVoiceSelect();

  // reflect current reading state
  try {
    const resp = await chrome.runtime.sendMessage({ type: "sc-get-state" });
    if (resp) setStatus(resp);
  } catch {}

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "sc-state") setStatus(msg.state);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    getSettings().then((s) => {
      settings = s;
      if (changes.highlightProfile || changes.highlightProfiles) renderProfiles();
      if (changes.favoriteProviders) { renderProviderOptions(); updateProviderStar(); }
      if ((changes.showOnlyFavoriteVoices || changes.favoriteVoices) && !voicesLoading) populateVoiceSelect();
    });
  });
}

function setStatus(s) {
  if (!s) return;
  const el = $("status");
  if (!s.siteEnabled) el.textContent = "disabled on this site";
  else if (!s.reading) el.textContent = "idle";
  else if (s.paused) el.textContent = "paused";
  else el.textContent = `reading ${s.currentSentence + 1}/${s.totalSentences} · ${Number(s.speed).toFixed(2)}x`;
  if (typeof s.speed === "number") {
    $("speed").value = s.speed;
    $("speed-val").textContent = `${s.speed.toFixed(2)}x`;
  }
}

// ---- wiring ------------------------------------------------------------
$("start").addEventListener("click", () => chrome.runtime.sendMessage({ type: "sc-command", name: "start-reading" }));
$("read-selection").addEventListener("click", () => chrome.runtime.sendMessage({ type: "sc-command", name: "start-reading-selection" }));
$("stop").addEventListener("click", () => chrome.runtime.sendMessage({ type: "sc-command", name: "stop-reading" }));
$("fav-prev").addEventListener("click", () => chrome.runtime.sendMessage({ type: "sc-command", name: "prev-favorite-voice" }));
$("fav-next").addEventListener("click", () => chrome.runtime.sendMessage({ type: "sc-command", name: "next-favorite-voice" }));

$("provider").addEventListener("change", async () => {
  await chrome.storage.local.set({ provider: $("provider").value });
  updateProviderStar();
  populateVoiceSelect();
});
$("provider-star").addEventListener("click", async () => {
  const p = $("provider").value;
  const cur = favProviders();
  const i = cur.findIndex((e) => e.provider === p);
  if (i >= 0) cur.splice(i, 1); else cur.push({ provider: p, label: "" });
  settings.favoriteProviders = cur;
  await chrome.storage.local.set({ favoriteProviders: cur });
  renderProviderOptions(); updateProviderStar(); populateVoiceSelect();
});
$("voice").addEventListener("change", persistVoice);
$("refresh-voices").addEventListener("click", populateVoiceSelect);
$("favorites-only").addEventListener("change", async () => {
  settings.showOnlyFavoriteVoices = $("favorites-only").checked;
  await chrome.storage.local.set({ showOnlyFavoriteVoices: settings.showOnlyFavoriteVoices });
  populateVoiceSelect();
});
$("star").addEventListener("click", async () => {
  const provider = $("provider").value;
  const voice = $("voice").value;
  const k = voiceKey(provider, voice);
  const cur = favs().slice();
  const i = cur.findIndex((f) => voiceKey(f.provider, f.voice) === k);
  if (i >= 0) cur.splice(i, 1);
  else cur.push({ provider, voice, label: "" });
  settings.favoriteVoices = cur;
  await chrome.storage.local.set({ favoriteVoices: cur });
  await populateVoiceSelect();
});

$("auto-speed").addEventListener("change", async (e) => { await chrome.storage.local.set({ autoSpeedUp: e.target.checked }); });
$("auto-every").addEventListener("change", async (e) => {
  const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
  e.target.value = n;
  await chrome.storage.local.set({ autoSpeedUpEvery: n });
});

$("speed").addEventListener("input", async (e) => {
  const v = parseFloat(e.target.value);
  $("speed-val").textContent = `${v.toFixed(2)}x`;
  await chrome.storage.local.set({ speed: v });
  chrome.runtime.sendMessage({ type: "sc-command", name: "speed-set", extra: { speed: v } }).catch(() => {});
});

$("global-enabled").addEventListener("change", async (e) => { await chrome.storage.local.set({ enabled: e.target.checked }); });

$("site-enabled").addEventListener("change", async (e) => {
  const host = currentTab ? hostKey(currentTab.url || "") : "";
  if (!host) return;
  const s = await getSettings();
  const rules = { ...(s.siteRules || {}), [host]: e.target.checked };
  await chrome.storage.local.set({ siteRules: rules });
  chrome.runtime.sendMessage({ type: "sc-command", name: "sc-refresh-site" }).catch(() => {});
});

$("options").addEventListener("click", () => chrome.runtime.openOptionsPage());

init();
