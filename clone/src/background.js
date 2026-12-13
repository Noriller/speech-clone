// background.js — MV3 service worker.
// Routes keyboard commands + context menus to the active tab's content script,
// tracks reading state, relays state back to the popup. No audio here (content
// script owns playback; keeps mixed-content + CORS simple).

import { getSettings, toggleSite, isSiteEnabled, DEFAULTS } from "./shared.js";

let activeReadingTabId = null;       // single reading session / panel across all tabs
const READING_START = new Set(["start-reading", "start-reading-selection", "start-reading-from-block", "toggle-reading", "toggle-play"]);
const READING_STOP = new Set(["stop-reading"]);

const COMMANDS = new Set([
  "start-reading", "stop-reading", "start-reading-selection", "toggle-reading",
  "toggle-site", "toggle-play", "rewind", "forward",
  "prev-sentence", "next-sentence", "speed-up", "speed-down",
  "toggle-favorite-voice", "next-favorite-voice", "prev-favorite-voice", "cycle-favorite",
]);

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function killPanelsExcept(keepTabId = null) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({}); } catch { return; }
  await Promise.all(tabs.map(async (tab) => {
    if (tab.id == null || tab.id === keepTabId) return;
    await send(tab.id, { type: "sc-panel-close" });   // stops reading, restores DOM, removes draggable panel
  }));
}

async function claimReadingTab(tabId) {
  if (tabId == null) return false;
  activeReadingTabId = tabId;
  await killPanelsExcept(tabId);                       // one reading tab + one draggable panel
  return true;
}

function releaseReadingTab(tabId = null) {
  if (tabId == null || activeReadingTabId == null || activeReadingTabId === tabId) activeReadingTabId = null;
}

function send(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        void chrome.runtime.lastError; // swallow "no receiver"
        resolve(resp ?? null);
      });
    } catch { resolve(null); }
  });
}

async function forwardCommand(name, extra = {}) {
  const tab = await activeTab();
  if (!tab || tab.id == null) return null;
  const url = tab.url || "";

  if (name === "toggle-site") {
    const res = await toggleSite(url);
    // tell content script to re-check
    await send(tab.id, { type: "sc-refresh-site" });
    return res;
  }

  // Reading commands are ignored on disabled sites.
  const settings = await getSettings();
  if (!(await isSiteEnabled(url, settings))) return { disabled: true };

  if (READING_STOP.has(name)) {
    const resp = await send(tab.id, { type: "sc-command", name, ...extra });
    releaseReadingTab(tab.id);
    return resp;
  }
  if (READING_START.has(name)) await claimReadingTab(tab.id);
  return send(tab.id, { type: "sc-command", name, ...extra });
}

// ---- keyboard commands -------------------------------------------------
chrome.commands.onCommand.addListener((command) => {
  if (!COMMANDS.has(command)) return;
  forwardCommand(command);
});

// ---- context menus -----------------------------------------------------
const MENU = {
  readSelection: "sc-read-selection",
  readPage: "sc-read-page",
  stop: "sc-stop",
  toggleSite: "sc-toggle-site",
};

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU.readSelection, title: "SpeechClone: Read selection", contexts: ["selection"] });
    chrome.contextMenus.create({ id: MENU.readPage, title: "SpeechClone: Read page", contexts: ["page", "selection"] });
    chrome.contextMenus.create({ id: MENU.stop, title: "SpeechClone: Stop", contexts: ["page", "selection"] });
    chrome.contextMenus.create({ id: MENU.toggleSite, title: "SpeechClone: Toggle on this site", contexts: ["page", "selection"] });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  setupMenus();
  // seed defaults once
  const got = await chrome.storage.local.get(DEFAULTS);
  await chrome.storage.local.set(got);
});
chrome.runtime.onStartup.addListener(setupMenus);
chrome.tabs.onRemoved.addListener((tabId) => { if (activeReadingTabId === tabId) activeReadingTabId = null; });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.id == null) return;
  const tabId = tab.id;
  if (info.menuItemId === MENU.readSelection) {
    forwardCommand("start-reading-selection");
  } else if (info.menuItemId === MENU.readPage) {
    forwardCommand("start-reading");
  } else if (info.menuItemId === MENU.stop) {
    send(tabId, { type: "sc-panel-close" }); releaseReadingTab(tabId);
  } else if (info.menuItemId === MENU.toggleSite) {
    forwardCommand("toggle-site");
  }
});

// ---- embedded WASM TTS (offscreen Kokoro) -----------------------------
let offscreenCreating = null;
async function ensureOffscreen() {
  try { if (await chrome.offscreen.hasDocument()) return; } catch {}
  if (offscreenCreating) { await offscreenCreating; return; }
  offscreenCreating = chrome.offscreen.createDocument({
    url: "offscreen/offscreen.html",
    reasons: ["WORKERS"],
    justification: "Run an embedded WASM (Kokoro) text-to-speech model locally.",
  }).catch((e) => { console.error("[SpeechClone] offscreen createDocument error:", e?.message || String(e)); if (!String(e).includes("Only a single offscreen")) throw e; });
  await offscreenCreating; offscreenCreating = null;
}
async function offscreenSend(msg) {
  await ensureOffscreen();
  // createDocument resolves before the offscreen page has finished evaluating
  // its scripts; retry until its onMessage listener is registered.
  let lastErr = null;
  for (let i = 0; i < 30; i++) {
    try { return await chrome.runtime.sendMessage({ ...msg, target: "offscreen" }); }
    catch (e) {
      lastErr = e;
      const text = e?.message || String(e);
      if (!/Receiving end does not exist|Could not establish connection/i.test(text)) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw lastErr;
}

// ---- messages from content / popup ------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  // Supertonic + Kokoro embedded voices (offscreen WASM/WebGPU)
  if (msg.type === "sc-supertonic-tts" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-supertonic-tts", text: msg.text || "", voice: msg.voice || "", lang: msg.lang || "", model: msg.model || "", devicePref: msg.devicePref || "", speed: msg.speed, steps: msg.steps })
      .then((resp) => sendResponse(resp ?? { ok: false }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) })); return true; }
  if (msg.type === "sc-supertonic-debug" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-supertonic-debug" }).then((r)=>sendResponse(r??{ok:false})).catch((e)=>sendResponse({ok:false,error:String(e)})); return true; }
  if (msg.type === "sc-supertonic-voices" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-supertonic-voices" }).then((r)=>sendResponse(r??{ok:false,voices:[]})).catch((e)=>sendResponse({ok:false,error:String(e)})); return true; }
  if (msg.type === "sc-supertonic-languages" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-supertonic-languages" }).then((r)=>sendResponse(r??{ok:false,languages:[]})).catch((e)=>sendResponse({ok:false,error:String(e)})); return true; }

  // embedded WASM voice (Kokoro in offscreen) requested by content script
  if (msg.type === "sc-embedded-tts" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-embedded-tts", text: msg.text || "", voice: msg.voice || "", model: msg.model || "", devicePref: msg.devicePref || "" })
      .then((resp) => sendResponse(resp ?? { ok: false, error: "no response from embedded TTS" }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }
  if (msg.type === "sc-embedded-voices" && msg.target !== "offscreen") {
    offscreenSend({ type: "sc-embedded-voices" })
      .then((resp) => sendResponse(resp ?? { ok: false, voices: [] }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  // live engine progress from the offscreen TTS document -> reading tab panel
  if (msg.type === "sc-engine-progress") {
    if (activeReadingTabId != null) send(activeReadingTabId, { type: "sc-engine-progress", provider: msg.provider, text: msg.text });
    sendResponse({ ok: true });
    return true;
  }

  // popup asks the active tab for state
  if (msg.type === "sc-get-state") {
    activeTab().then((tab) => {
      if (!tab || tab.id == null) { sendResponse(null); return; }
      send(tab.id, { type: "sc-get-state" }).then((resp) => sendResponse(resp));
    });
    return true;
  }

  // Content-script requests: one reading tab + panel across extension.
  if (msg.type === "sc-claim-reading") {
    const tabId = sender.tab?.id ?? null;
    claimReadingTab(tabId).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false })); return true;
  }
  if (msg.type === "sc-release-reading") {
    releaseReadingTab(sender.tab?.id ?? null); sendResponse({ ok: true }); return true;
  }

  // popup asks to forward a command to active tab
  if (msg.type === "sc-command") {
    forwardCommand(msg.name, msg.extra || {}).then((resp) => sendResponse(resp ?? null));
    return true;
  }

  // popup asks to toggle site
  if (msg.type === "sc-toggle-site") {
    activeTab().then((tab) => {
      if (!tab) { sendResponse(null); return; }
      forwardCommand("toggle-site").then((resp) => sendResponse(resp ?? null));
    });
    return true;
  }

  // content broadcasts reading state; popups listen on chrome.runtime directly.
  // (No re-broadcast from background -> avoids feedback loops.)
  if (msg.type === "sc-state") return false;

  return false;
});
