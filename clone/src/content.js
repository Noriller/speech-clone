/* content.js — SpeechClone content script (classic script, no imports).
 *
 * Reads readable text, wraps words in spans, synthesizes audio per sentence
 * (browser speechSynthesis OR self-hosted server), keeps a word-level timing
 * schedule, and highlights the current word + sentence in sync, with
 * auto-scroll. Injects a draggable side player + per-block play buttons.
 */
(() => {
  "use strict";

  const NS = "sc";
  const EXT = (typeof chrome !== "undefined" && chrome.runtime) ? chrome : null;

  const DEFAULTS = {
    enabled: true, siteRules: {}, siteDefault: true,
    provider: "browser", voice: "", model: "", supertonicModelBase: "", supertonicSteps: 8, favoriteVoices: [], favoriteProviders: [], showOnlyFavoriteVoices: false, embeddedBackend: "auto", supertonicLang: "en",
    serverUrl: "http://localhost:5050", apiKey: "", selfHostedStyle: "openai",
    speed: 1.0, minSpeed: 0.25, maxSpeed: 5.0, speedStep: 0.05,
    autoSpeedUp: false, autoSpeedUpEvery: 0, autoSpeedMax: 5.0,
    highlight: true, highlightWord: true, highlightSentence: true,
    highlightProfile: 0,
    highlightProfiles: [
      { word: "#ffe066", sentence: "#ffe066" },
      { word: "#7dd3fc", sentence: "#f472b6" },
    ],
    autoScroll: true, dyslexicFont: false,
    rewindSeconds: 10, forwardSeconds: 10,
    showSidePlayer: true, showPlayButtons: true, panelPos: null, panelCollapsed: false,
    prefetchCount: 1,          // X: preload next X parts; actual prefetch = X + ceil(X * speed), X >= 1
    prefetchParallelism: 1,    // P: max simultaneous in-flight synthesis; 1 sequential, P parallel (ordered)
    prefetchBack: null,        // B sentences already played to KEEP in buffer; null = match forward; 0 = discard past
    maxConsecutiveFailures: 3, // stop after N failed sentences in a row; don't silently skip whole doc
    clickToListen: true,       // click a word / sentence / block to jump + read from there
    hoverToListen: true,       // hover shows sentence/word target + overlay; click it to jump
    debugEnabled: false,       // Options diagnostic + per-sentence pipeline
    debugOnPlayer: false,      // additionally show rendering/queue pipeline on draggable player
  };

  // Adaptive auto-speed cadence: at speed s, bump +step
  // after `threshold(s)` words; bracket table + fallback. (capped at maxSpeed.)
  const AUTO_SPEED_TABLE = [
    { min: 0.5, max: 1.0, mult: 3 }, { min: 1.1, max: 1.5, mult: 4 },
    { min: 1.6, max: 2.0, mult: 5 }, { min: 2.1, max: 2.5, mult: 10 },
    { min: 2.6, max: 3.0, mult: 20 }, { min: 3.1, max: 3.5, mult: 20 },
    { min: 3.6, max: 4.0, mult: 25 }, { min: 4.1, max: 5.0, mult: 25 },
  ];
  const round1 = (x) => Math.round(x * 10) / 10;
  const round50 = (x) => Math.round(x / 50) * 50;
  function autoSpeedThreshold(s) {
    const t = round1(s);
    const row = AUTO_SPEED_TABLE.find((r) => t >= r.min && t <= r.max);
    if (!row) return 600;
    return Math.max(40, round50(200 * t * row.mult));
  }

  // ------------------------------------------------------------------ state
  let settings = { ...DEFAULTS };
  let settingsReady = null;      // resolves once the first storage load completes
  let siteEnabled = true;
  let state = makeState();
  let wrappedRoot = null;      // element we mutated
  let words = [];              // [{el, text, block, sentence}]
  let sentences = [];          // [{wordStart, wordEnd, text, block, index}]
  let blocks = [];             // [{el, blockIndex}]
  let audio = null;            // HTMLAudioElement for self-hosted
  let currentObjectUrl = null;
  let synthCache = new Map();  // sentenceIndex -> Promise<{ blob: Blob, marks: any[]|null }|null>
  let sentenceMeta = new Map(); // sentenceIndex -> rendering/ready/failed/played/pruned diagnostics (no audio bytes retained beyond synthCache)
  let debugEvents = [];         // bounded pipeline event log for Options diagnostics
  let lastSynthesisError = null;
  let readingStartedAt = null;
  let sentenceRenderStartedAt = new Map(); // sentenceIndex -> performance.now()
  let rafId = null;
  let schedule = [];           // current sentence word schedule [{i, start, end}]
  let scheduleSentence = -1;
  let currentSentence = -1;
  let currentWord = -1;
  let consecutiveFailures = 0;        // consecutive sentences with no audio / synthesis error
  let maxConsecutiveFailures = 3;     // stop reading after this many in a row instead of skipping whole doc
  let activeWordEls = [];
  let sentenceWordEls = [];
  let lastScrolledWord = -1;
  let followScroll = true;          // auto-scroll follows the reading position
  let readingDistanceFloor = 0;     // closest viewport distance seen since the current word started
  let wordsConsumedSinceSpeedChange = 0;
  let sentencesSinceSpeedChange = 0;
  let consumedWords = new Set();
  let playing = false;
  let paused = false;
  let engine = "browser";      // resolved provider
  let panelHost = null;
  let panelRoot = null;
  let panelVisible = false;      // per-tab; only active reading tab shows panel; closing removes it
  let engineStatusText = "";     // transient engine stage (downloading, compiling shaders, ...)
  let panelPos = { left: null, top: null };

  function makeState() {
    return {
      reading: false, paused: false, provider: "browser", voice: "",
      speed: 1, autoSpeedUp: false, currentSentence: -1, totalSentences: 0,
      currentWord: -1, totalWords: 0, highlight: true, siteEnabled: true,
      title: "", source: "", // "page" | "selection" | "block"
    };
  }

  // ------------------------------------------------------------- utilities
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function hostKey() {
    try { return new URL(location.href).hostname.replace(/^www\./, ""); } catch { return ""; }
  }

  function getStorage(keys) {
    return new Promise((resolve) => {
      try { EXT.storage.local.get(keys, (v) => resolve(v || {})); }
      catch { resolve({}); }
    });
  }
  function setStorage(obj) {
    return new Promise((resolve) => { try { EXT.storage.local.set(obj, resolve); } catch { resolve(); } });
  }

  async function loadSettings() {
    const got = await getStorage(DEFAULTS);
    settings = { ...DEFAULTS, ...got };
    const requestedMaxConsecutiveFailures = Number(settings.maxConsecutiveFailures ?? 3);
    maxConsecutiveFailures = Number.isFinite(requestedMaxConsecutiveFailures) ? Math.max(1, Math.floor(requestedMaxConsecutiveFailures)) : 3;
    const host = hostKey();
    siteEnabled = !!settings.enabled && (
      Object.prototype.hasOwnProperty.call(settings.siteRules || {}, host)
        ? !!settings.siteRules[host] : !!settings.siteDefault);
    return settings;
  }

  function broadcast() {
    state.reading = playing; state.paused = paused;
    state.provider = engine; state.voice = settings.voice;
    state.speed = settings.speed; state.autoSpeedUp = settings.autoSpeedUp;
    state.currentSentence = currentSentence; state.currentWord = currentWord;
    state.totalSentences = sentences.length; state.totalWords = words.length;
    state.highlight = settings.highlight; state.siteEnabled = siteEnabled;
    try { EXT.runtime.sendMessage({ type: "sc-state", state: { ...state } }, () => void EXT.runtime.lastError); } catch {}
    renderPanel();
  }

  // --------------------------------------------------------- text handling
  const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,div,section,article,figure,figcaption";
  const SKIP_SELECTOR = "script,style,noscript,iframe,svg,canvas,audio,video,textarea,input,select,option,button,.sc-play-btn,.sc-player";
  const BLOCK_TAGS = new Set(["P","H1","H2","H3","H4","H5","H6","LI","BLOCKQUOTE","PRE","TD","TH","DIV","SECTION","ARTICLE","FIGURE","FIGCAPTION","BODY"]);
  // words incl. letters/digits; keep punctuation attached to word
  const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’\-]*[\p{L}\p{N}]|[\p{L}\p{N}]|[\p{P}\p{S}]/gu;

  function isHidden(el) {
    if (!el) return true;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return true;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return true;
    return false;
  }

  function blockAncestor(node, root) {
    let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (el && el !== root) {
      if (BLOCK_TAGS.has(el.tagName)) return el;
      el = el.parentElement;
    }
    return root;
  }

  function pickRoot() {
    // Gmail: prefer an actual opened message body (.a3s = Gmail body class)
    const host = location.hostname.replace(/^www\./, "");
    if (host === "mail.google.com" || host.endsWith(".google.com")) {
      const bodies = [...document.querySelectorAll(".a3s, .a3s.aiL, [role='main'] .a3s")]
        .filter((el) => !isHidden(el) && ((el.innerText || el.textContent || "").trim().length > 1));
      if (bodies.length) {
        // pick the largest visible body
        bodies.sort((a, b) => ((b.innerText || b.textContent || "").length - (a.innerText || a.textContent || "").length));
        return bodies[0];
      }
    }
    // live apps keep old (hidden) views around; never pick a hidden main
    const mains = [...document.querySelectorAll("article, main, [role='main']")]
      .filter((el) => !isHidden(el) && (el.innerText || "").trim().length > 200);
    if (mains.length) return mains[0];
    return document.body || document.documentElement;
  }

  // collect ordered text nodes under root, skipping noise
  function collectTextNodes(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        if (p.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (isHidden(p)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) out.push(n);
    return out;
  }

  // Build word list (order = document order) WITHOUT mutating yet.
  function buildWordList(root) {
    const nodes = collectTextNodes(root);
    const result = []; // {node, tokenStart, tokenEnd, text}
    const blockOrder = new Map();
    for (const node of nodes) {
      const block = blockAncestor(node, root);
      if (!blockOrder.has(block)) blockOrder.set(block, blockOrder.size);
      const str = node.nodeValue;
      WORD_RE.lastIndex = 0;
      let m;
      while ((m = WORD_RE.exec(str))) {
        result.push({ node, start: m.index, end: m.index + m[0].length, text: m[0], block });
      }
    }
    return { raw: result, blockOrder };
  }

  // Wrap each word token in a span. Returns {words, blocks}.
  function wrapWords(raw, blockOrder) {
    const wordsOut = [];
    const blocksOut = [];
    // group tokens by node, wrap descending so offsets stay valid
    const byNode = new Map();
    for (const tok of raw) {
      if (!byNode.has(tok.node)) byNode.set(tok.node, []);
      byNode.get(tok.node).push(tok);
    }
    // We need stable global order. Wrap first, then collect spans in document order.
    for (const [node, toks] of byNode) {
      const parent = node.parentNode;
      if (!parent) continue;
      const str = node.nodeValue;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      toks.sort((a, b) => a.start - b.start);
      for (const tok of toks) {
        if (tok.start > cursor) frag.appendChild(document.createTextNode(str.slice(cursor, tok.start)));
        const span = document.createElement("span");
        span.className = `${NS}-word`;
        span.textContent = tok.text;
        span.setAttribute(`data-${NS}-word`, "1");
        frag.appendChild(span);
        tok.span = span;
        cursor = tok.end;
      }
      if (cursor < str.length) frag.appendChild(document.createTextNode(str.slice(cursor)));
      parent.replaceChild(frag, node);
    }
    // collect spans in document order
    const spans = wrappedRoot.querySelectorAll(`.${NS}-word`);
    const orderedToks = raw.slice().sort((a, b) => compareDocPos(a.span, b.span));
    // simpler: iterate spans DOM order
    const spanSet = new Set(orderedToks.map((t) => t.span).filter(Boolean));
    const orderedSpans = [...spans].filter((s) => spanSet.has(s));
    // block map for spans
    for (const span of orderedSpans) {
      const block = blockAncestor(span, wrappedRoot);
      const blockIndex = blockOrder.has(block) ? blockOrder.get(block) : 0;
      wordsOut.push({ el: span, text: span.textContent, block, blockIndex });
    }
    // blocks list
    for (const [el, idx] of [...blockOrder.entries()].sort((a, b) => a[1] - b[1])) {
      blocksOut.push({ el, blockIndex: idx });
    }
    return { words: wordsOut, blocks: blocksOut };
  }

  function compareDocPos(a, b) {
    if (a === b) return 0;
    const pos = a.compareDocumentPosition(b);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  }

  // ------------------------------------------------------- sentence model
  const ABBREV = new Set(["mr","mrs","ms","dr","prof","sr","jr","st","vs","etc","e.g","i.e","a.m","p.m","u.s","u.k","no","fig","approx"]);
  function endsSentence(word) {
    // word ends with . ! ? … possibly followed by closing quote/bracket
    const m = word.match(/([.!?…]+)(["'”’)\]]*)$/);
    if (!m) return false;
    const punct = m[1];
    if (punct === ".") {
      const stripped = word.replace(/["'”’)\]]+$/, "");
      const base = stripped.replace(/\.+$/, "").toLowerCase();
      if (ABBREV.has(base)) return false;
      if (/\d\.\d/.test(stripped)) return false; // decimal
      // single initial like "A."
      if (/(^|\s)[\p{L}]\.$/u.test(stripped)) return false;
    }
    return true;
  }

  function buildSentences(wordsList) {
    const sents = [];
    let start = 0;
    let curBlock = null;
    const flush = (endExclusive) => {
      if (endExclusive <= start) return;
      const slice = wordsList.slice(start, endExclusive);
      sents.push({
        index: sents.length,
        wordStart: start,
        wordEnd: endExclusive - 1,
        text: slice.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim(),
        block: slice[0].block,
        blockIndex: slice[0].blockIndex,
      });
      start = endExclusive;
    };
    for (let i = 0; i < wordsList.length; i++) {
      const w = wordsList[i];
      // break at block boundary
      if (curBlock && w.block !== curBlock) { flush(i); curBlock = w.block; }
      curBlock = w.block;
      if (endsSentence(w.text)) flush(i + 1);
    }
    flush(wordsList.length);
    // tag sentence index on words
    for (const s of sents) {
      for (let i = s.wordStart; i <= s.wordEnd; i++) if (wordsList[i]) wordsList[i].sentence = s.index;
    }
    return sents;
  }

  // ------------------------------------------------------- timing model
  function wordWeight(w) {
    const len = w.replace(/[^\p{L}\p{N}]/gu, "").length || w.length || 1;
    let weight = Math.max(1, len);
    // punctuation pauses
    if (/[.!?…]["'”’)\]]*$/.test(w)) weight += 3.2;
    else if (/[,;:]["'”’)\]]*$/.test(w)) weight += 1.6;
    else if (/["'”’)\]]$/.test(w)) weight += 0.4;
    if (/^\d+$/.test(w)) weight += Math.min(2, len * 0.15); // numbers take a beat
    return weight;
  }

  // Build per-word schedule in source-time seconds for one sentence.
  function scheduleForSentence(sentence, totalDuration) {
    const n = sentence.wordEnd - sentence.wordStart + 1;
    const ws = [];
    let total = 0;
    for (let i = sentence.wordStart; i <= sentence.wordEnd; i++) {
      const wt = wordWeight(words[i] ? words[i].text : "");
      ws.push(wt); total += wt;
    }
    const dur = Math.max(0.05, totalDuration || 0);
    // small leading/trailing silence padding
    const pad = Math.min(0.05, dur * 0.03);
    const usable = Math.max(0.02, dur - 2 * pad);
    let t = pad;
    const out = [];
    for (let k = 0; k < n; k++) {
      const wdur = usable * (ws[k] / total);
      out.push({ i: sentence.wordStart + k, start: t, end: t + wdur });
      t += wdur;
    }
    return out;
  }

  // If a provider returns speechMarks, map onto our word indices.
  function scheduleFromMarks(sentence, marks) {
    // marks: [{type,startTime,endTime,start,end,value}] times in seconds, chars relative to sentence text
    const wordMarks = (marks || []).filter((m) => m.type === "word" || m.type === "WORD" || !m.type);
    if (!wordMarks.length) return null;
    // Build char-offset map for sentence words
    const text = sentence.text;
    const positions = []; // word char start in text
    let searchFrom = 0;
    for (let i = sentence.wordStart; i <= sentence.wordEnd; i++) {
      const wtext = words[i].text;
      let idx = text.indexOf(wtext, searchFrom);
      if (idx < 0) idx = searchFrom;
      positions.push(idx);
      searchFrom = idx + wtext.length;
    }
    const out = [];
    for (let k = 0; k < positions.length; k++) {
      const startChar = positions[k];
      const endChar = k + 1 < positions.length ? positions[k + 1] : text.length;
      // find mark whose [start,end] best overlaps [startChar,endChar]
      let best = null, bestOverlap = -1;
      for (const m of wordMarks) {
        const ms = typeof m.start === "number" ? m.start : 0;
        const me = typeof m.end === "number" ? m.end : ms + (m.value ? m.value.length : 0);
        const overlap = Math.min(me, endChar) - Math.max(ms, startChar);
        if (overlap > bestOverlap) { bestOverlap = overlap; best = m; }
      }
      const start = best ? (best.startTime ?? best.start ?? 0) : 0;
      const end = best ? (best.endTime ?? best.end ?? start + 0.1) : start + 0.1;
      out.push({ i: sentence.wordStart + k, start, end });
    }
    return out;
  }

  // ------------------------------------------------------- TTS providers
  // Fully embedded WASM voice: Kokoro-82M in an offscreen document.
  async function synthesizeEmbedded(sentenceText) {
    const resp = await EXT.runtime.sendMessage({
      type: "sc-embedded-tts", target: "background",
      text: sentenceText, voice: settings.voice || "af_heart", model: settings.model || "",
      devicePref: settings.embeddedBackend || "auto",
    });
    if (!resp || !resp.ok) throw new Error(resp?.error || "embedded TTS failed");
    const bin = Uint8Array.from(atob(resp.b64), (c) => c.charCodeAt(0));
    const blob = new Blob([bin], { type: resp.mime || "audio/wav" });
    return { blob, marks: null };
  }

  // Supertonic-3 (ONNX; WASM + WebGPU + CPU; 44.1kHz; 10 voices; 31 langs incl pt+en; OpenRAIL-M)
  async function synthesizeSupertonic(sentenceText) {
    const resp = await EXT.runtime.sendMessage({
      type: "sc-supertonic-tts", target: "background",
      text: sentenceText, voice: settings.voice || "M1",
      lang: settings.supertonicLang || "en",
      model: settings.supertonicModelBase || "",   // Supertonic model base, separate from selfhosted/Kokoro `model`
      steps: settings.supertonicSteps,
      devicePref: settings.embeddedBackend || "auto",
    });
    if (!resp || !resp.ok) { const err = resp?.error || resp?.message || "Supertonic TTS failed"; console.error("[SpeechClone] Supertonic response", resp); throw new Error(err); }
    const bin = Uint8Array.from(atob(resp.b64), (c) => c.charCodeAt(0));
    return { blob: new Blob([bin], { type: resp.mime || "audio/wav" }), marks: null };
  }

  // Returns { blob, marks } — marks optional.
  async function synthesize(sentenceText) {
    if (engine === "browser") return null; // handled by speechSynthesis path
    if (engine === "embedded") return synthesizeEmbedded(sentenceText);
    if (engine === "supertonic") return synthesizeSupertonic(sentenceText);
    const style = settings.selfHostedStyle || "openai";
    const base = (settings.serverUrl || "").replace(/\/+$/, "");
    const headers = { "Content-Type": "application/json" };
    if (settings.apiKey) headers["Authorization"] = `Bearer ${settings.apiKey}`;

    let url, body;
    if (style === "openai") {
      url = `${base}/v1/audio/speech`;
      body = {
        model: settings.model || "tts-1",
        input: sentenceText,
        voice: settings.voice || "default",
        response_format: "wav",
        speed: 1, // speed applied client-side via playbackRate
      };
    } else { // "simple"
      url = `${base}/tts`;
      body = { text: sentenceText, voice: settings.voice || "default", model: settings.model || undefined, speed: 1 };
    }

    const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    if (!resp.ok) throw new Error(`TTS server ${resp.status} ${resp.statusText}`);
    const ctype = resp.headers.get("content-type") || "";
    let blob, marks = null;
    if (ctype.includes("application/json")) {
      // server may return { audioBase64, speechMarks } or { audio, speechMarks }
      const j = await resp.json();
      const b64 = j.audioBase64 || j.audio || j.audioData || "";
      const fmt = j.audioFormat || "wav";
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      blob = new Blob([bin], { type: fmt === "mp3" ? "audio/mpeg" : `audio/${fmt}` });
      marks = j.speechMarks || j.speech_marks || j.wordMarks || null;
    } else {
      blob = await resp.blob();
      const marksHdr = resp.headers.get("x-speech-marks");
      if (marksHdr) { try { marks = JSON.parse(marksHdr); } catch {} }
    }
    return { blob, marks };
  }

  // ---- diagnostic pipeline (Options > Debug; read-only; no secrets) ----
  const DEBUG_EVENT_LIMIT = 250;
  const sentencePreview = (s, n = 90) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  function scrubDebugString(v) {
    let s = String(v || "");
    try { if (settings.apiKey) s = s.split(settings.apiKey).join("[redacted]"); } catch {}
    return s
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
      .replace(/((?:api[_-]?key|token|password|secret)=)[^&\s]+/gi, "$1[redacted]")
      .slice(0, 800);
  }
  function debugLog(type, msg = "", extra = {}) {
    try {
      const safeExtra = { ...extra }; if (safeExtra.error) safeExtra.error = scrubDebugString(safeExtra.error);
      debugEvents.push({ at: new Date().toISOString(), type, msg: scrubDebugString(msg).slice(0, 500), ...safeExtra });
      if (debugEvents.length > DEBUG_EVENT_LIMIT) debugEvents.splice(0, debugEvents.length - DEBUG_EVENT_LIMIT);
    } catch {}
  }
  function markSentence(idx, status, patch = {}) {
    if (idx == null || idx < 0) return;
    const prev = sentenceMeta.get(idx) || {};
    const safePatch = { ...patch }; if (safePatch.error) safePatch.error = scrubDebugString(safePatch.error);
    sentenceMeta.set(idx, { ...prev, ...safePatch, status, updatedAt: new Date().toISOString() });
    debugLog(status, safePatch.error || safePatch.reason || "", { idx, preview: sentencePreview(sentences[idx]?.text), ...safePatch });
    try { if (panelRoot) renderMiniPipeline(); } catch {}
  }
  function prefetchSchedulerSnapshot() {
    const cur = currentSentence < 0 ? 0 : currentSentence;
    const total = sentences.length;
    const target = engine === "browser" ? 0 : prefetchAheadCount();
    const P = prefetchParallelism();
    let schedulerInStock = 0;
    let renderingAheadCount = 0;
    let readyAheadCount = 0;
    let failedAheadCount = 0;
    const renderingAhead = [];
    const readyAhead = [];
    const pendingAhead = [];
    const failedAhead = [];
    const queuedToRender = [];        // pending phrases inside the forward prefetch target, in order
    for (let i = cur + 1; i < total; i++) {
      const inFlight = inFlightPrefetch.has(i);
      const inCache = synthCache.has(i);
      const m = sentenceMeta.get(i) || {};
      const withinTarget = i - cur <= target;
      if (inCache) { schedulerInStock++; if (withinTarget) readyAhead.push(i); readyAheadCount += withinTarget ? 1 : 0; }
      else if (inFlight) { if (withinTarget) renderingAhead.push(i); renderingAheadCount += withinTarget ? 1 : 0; }
      else if (withinTarget) {
        if (m.status === "failed") { failedAhead.push(i); failedAheadCount += 1; }
        else { pendingAhead.push(i); queuedToRender.push(i); }
      }
    }
    const schedulerWanted = Math.max(0, target - schedulerInStock);
    const schedulerCanStart = Math.max(0, P - inFlightPrefetch.size);
    const schedulerToRequest = Math.max(0, Math.min(schedulerWanted, schedulerCanStart));
    let scan = cur + 1; let remaining = schedulerToRequest; const nextToRequest = [];
    while (remaining > 0 && scan < total) {
      while (scan < total && synthCache.has(scan)) scan++;
      if (scan >= total) break;
      if (sentenceMeta.get(scan)?.status === "failed") break;   // preserve in-order scheduling; current failed sentence retries explicitly
      nextToRequest.push(scan); scan++; remaining--;
    }
    return {
      cur, total, targetForward:target, prefetchTarget:target, prefetchParallelism:P,
      schedulerInStock, schedulerWanted, schedulerCanStart, schedulerToRequest, nextToRequest,
      renderingAhead, readyAhead, pendingAhead, failedAhead, queuedToRender,
      renderingAheadCount, readyAheadCount, failedAheadCount,
      waitingToRender:queuedToRender.filter((i) => !nextToRequest.includes(i)),
      rendering:[...inFlightPrefetch].sort((a,b)=>a-b),
      schedulerBufferFull:target > 0 && schedulerInStock >= target,
    };
  }

  function pipelineStatus(idx, schedulerSnapshot = null) {
    const m = sentenceMeta.get(idx) || {};
    const inFlight = inFlightPrefetch.has(idx);
    const inCache = synthCache.has(idx);
    let status = m.status || "pending";
    if (inFlight && status !== "failed") status = "rendering";
    else if (inCache && status === "rendering") status = "ready";
    if (idx === currentSentence && playing) {
      if (status === "rendering") { /* rendering currently selected sentence, not playing yet */ }
      else if (status === "failed") { /* failed */ }
      else if (paused) status = "current-paused";
      else status = "playing";
    } else if (status === "playing" || status === "current-paused") status = m.playedAt ? "played" : (inCache ? "ready" : "played");
    const scheduler = schedulerSnapshot || prefetchSchedulerSnapshot();
    if (status === "pending" && scheduler.queuedToRender.includes(idx)) status = "queued";
    return { status, metaStatus: m.status || "pending", inCache, inFlight, meta: m };
  }
  function resetSentencePipeline(reason = "reset") {
    sentenceMeta = new Map();
    sentenceRenderStartedAt = new Map();
    for (let i = 0; i < sentences.length; i++) sentenceMeta.set(i, { status: "pending" });
    readingStartedAt = Date.now();
    debugLog("reset", reason, { totalSentences: sentences.length });
  }
  function clearSynthCacheDebug(reason = "clear", idxs = null) {
    if (idxs) for (const k of idxs) markSentence(k, "pruned", { reason });
    else for (const k of sentenceMeta.keys()) {
      const m = sentenceMeta.get(k);
      if (m?.status !== "played" && m?.status !== "failed") markSentence(k, "cleared", { reason });
    }
    debugLog("cache-clear", reason, { cacheSizeBeforeClear: synthCache.size });
  }
  function clearSynthCache(reason = "clear") {
    renderGeneration++;
    clearSynthCacheDebug(reason);
    synthCache.clear(); inFlightPrefetch.clear();
    try { renderMiniPipeline(); } catch {}
  }

  function prefetch(idx) {
    if (engine === "browser") return;
    if (idx < 0 || idx >= sentences.length) return;
    if (synthCache.has(idx)) return;
    const gen = renderGeneration;
    inFlightPrefetch.add(idx);
    const startedAt = performance.now();
    sentenceRenderStartedAt.set(idx, startedAt);
    markSentence(idx, "rendering", { source: "prefetch", renderStartedAt: Date.now() });
    const p = synthesize(sentences[idx].text)
      .then((res) => {
        if (gen !== renderGeneration) return res;              // stopped / cleared / voice changed while rendering
        const ok = !!(res && res.blob);
        const audioBytes = ok ? (res.blob.size || 0) : 0;
        const marksCount = Array.isArray(res?.marks) ? res.marks.length : 0;
        const synthesisMs = Math.round(performance.now() - startedAt);
        if (ok) markSentence(idx, "ready", { source: "prefetch", audioBytes, marksCount, synthesisMs, renderedAt: new Date().toISOString() });
        else {
          // Failed sentences are not valid buffered audio; don't let `.has()`
          // count them as in-stock or block later in-order prefetch slots.
          if (synthCache.get(idx) === p) synthCache.delete(idx);
          markSentence(idx, "failed", { source: "prefetch", error: lastSynthesisError || "no audio returned", synthesisMs });
        }
        return res;
      })
      .catch((e) => {
        if (gen === renderGeneration) {
          console.warn("[SpeechClone] prefetch", e);
          lastSynthesisError = scrubDebugString(e?.message || String(e));
          if (synthCache.get(idx) === p) synthCache.delete(idx);   // failed `.catch(()=>null)` entries are not ready audio
          markSentence(idx, "failed", { source: "prefetch", error: lastSynthesisError, synthesisMs: Math.round(performance.now() - startedAt) });
        }
        return null;
      })
      .then((res) => { if (gen === renderGeneration) { inFlightPrefetch.delete(idx); pumpPrefetch(); } return res; });   // when this slot finishes, start the next in order
    synthCache.set(idx, p);
  }

  // Number of sentences to preload ahead. X (prefetchCount, >=1) plus X * speed
  // (rounded up): "X + ceil(X * speed)". Higher speed drains the buffer faster,
  // so preload more.
  function prefetchAheadCount() {
    const requestedX = Number(settings.prefetchCount ?? settings.prefetchAhead ?? 1);
    const X = Number.isFinite(requestedX) ? Math.max(1, Math.floor(requestedX)) : 1;
    const requestedSpeed = Number(settings.speed);
    const speed = clamp(Number.isFinite(requestedSpeed) && requestedSpeed > 0 ? requestedSpeed : 1, settings.minSpeed ?? 0.25, settings.maxSpeed ?? 5);
    return X + Math.ceil(X * speed);
  }

  // INCREMENTAL prefetch: rolling buffer. `pumpPrefetch()` checks how many
  // sentences ahead are already in stock (in-flight + ready, `synthCache`); if
  // below target, it starts the lowest not-yet-requested sentence(s), in order.
  //
  //   in-stock target   = prefetchAheadCount()   = X + ceil(X*speed)
  //   parallel slots    = prefetchParallelism()   = P  (P=1 -> strictly one at a
  //                        time; P>1 -> up to P phrases synthesizing in parallel,
  //                        still in order; FIFO/single-thread backends serialize.)
  //
  // `prefetch()` re-pumps when one finishes; `playSentence` re-pumps when a
  // sentence is consumed. Phrases are always *requested* in order; with P=1 they
  // are *rendered* one at a time; with P>1 up to P render concurrently.
  let inFlightPrefetch = new Set();
  let renderGeneration = 0; // invalidate in-flight renders on stop / voice change / cache clear

  function prefetchParallelism() {
    const requested = Number(settings.prefetchParallelism ?? settings.prefetchBatch ?? 1);
    return Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 1;
  }

  function pumpPrefetch() {
    if (engine === "browser") return;
    if (!playing) return;              // stopped reading: don't let late renders start more renders
    const cur = currentSentence < 0 ? 0 : currentSentence;
    const target = prefetchAheadCount();
    if (target <= 0) return;

    let inStock = 0;
    for (let i = cur + 1; i < sentences.length; i++) {
      if (synthCache.has(i)) inStock++;
    }
    if (inStock >= target) return;         // buffer full

    let wanted = target - inStock;                          // how many more to have in stock
    let canStart = Math.max(0, prefetchParallelism() - inFlightPrefetch.size);   // parallel slots
    let toRequest = Math.max(0, Math.min(wanted, canStart));

    let i = cur + 1;
    while (toRequest > 0 && i < sentences.length) {
      while (i < sentences.length && synthCache.has(i)) i++;   // lowest not-yet-requested, in order
      if (i >= sentences.length) break;
      if (sentenceMeta.get(i)?.status === "failed") break;   // don't retry-storm; playSentence retries it when reached
      prefetch(i);               // `prefetch` re-pumps on completion
      i++; toRequest--;
    }
  }

  // ---- cache trimming ---------------------------------------------------
  // `synthCache` holds per-sentence synthesis promises; entries are created by
  // `prefetch`, and failed prefetches are removed instead of counting as ready
  // audio. Without trimming, retained audio grows throughout a reading.
  // `trimSynthCache(cur)` runs after `cur` is consumed.
  //   FORWARD in-stock target = prefetchAheadCount()
  //   BACK retained            = retainBackCount()
  // Already-played promises are kept for `jumpToWord`, `prevSentence`, rewind,
  // replay. Setting `prefetchBack`:
  //   null / unset   -> match forward target  (keep as much back as forward)
  //   0              -> discard past          (keep only sentence cur-1)
  //   B (>=1)        -> keep up to B already-played sentences
  function retainBackCount() {
    const v = settings.prefetchBack;
    if (v == null || v === "" || v === true) return prefetchAheadCount();   // null -> match forward
    if (v === false) return 0;                                              // discard past
    return Math.max(0, Math.floor(Number(v) || 0));
  }
  function trimSynthCache(upto) {
    const back = retainBackCount();       // B; `k < upto - B` pruned; B=0 drop past; B=1 keep k=upto-1
    const pruned = [];
    for (const k of synthCache.keys()) if (k < upto - back) { synthCache.delete(k); pruned.push(k); }
    if (pruned.length) {
      for (const k of pruned) markSentence(k, "pruned", { retained: false, prunedAt: new Date().toISOString() });
      debugLog("trim", `keep back B=${back}`, { upto, pruned });
    }
  }

  // ------------------------------------------------------- audio playback
  function ensureAudio() {
    if (audio) return audio;
    audio = new Audio();
    audio.preload = "auto";
    audio.crossOrigin = "anonymous";
    audio.addEventListener("ended", onSentenceEnd);
    audio.addEventListener("error", () => { markSentence(currentSentence, "failed", { error: audio?.error?.message || `audio error ${audio?.error?.code ?? ""}` }); onSentenceEnd(); });
    return audio;
  }

  function clearWordHighlights() {
    for (const el of activeWordEls) el.classList.remove(`${NS}-active-word`);
    activeWordEls = [];
    for (const el of sentenceWordEls) el.classList.remove(`${NS}-in-sentence`);
    sentenceWordEls = [];
  }

  function setSentenceHighlight(sentence) {
    for (const el of sentenceWordEls) el.classList.remove(`${NS}-in-sentence`);
    sentenceWordEls = [];
    if (!settings.highlight || !settings.highlightSentence) return;
    for (let i = sentence.wordStart; i <= sentence.wordEnd; i++) {
      const el = words[i] && words[i].el;
      if (el) { el.classList.add(`${NS}-in-sentence`); sentenceWordEls.push(el); }
    }
  }

  function setWordHighlight(wordIndex) {
    if (wordIndex === currentWord) return;
    countConsumed(wordIndex);
    currentWord = wordIndex;
    for (const el of activeWordEls) el.classList.remove(`${NS}-active-word`);
    activeWordEls = [];
    if (!settings.highlight || !settings.highlightWord) { broadcast(); return; }
    const el = words[wordIndex] && words[wordIndex].el;
    if (el) { el.classList.add(`${NS}-active-word`); activeWordEls.push(el); }
    if (settings.autoScroll && followScroll && el && wordIndex !== lastScrolledWord) {
      lastScrolledWord = wordIndex;
      readingDistanceFloor = Infinity;   // new reading position: reset the "moved away" baseline
      scrollWordIntoView(el);
    }
    broadcast();
  }

  // ---- scroll stickiness -------------------------------------------------
  // Auto-scroll follows the reading word, but scrolling away from it detaches
  // the follow (reading keeps going; the player shows a "Back to reading"
  // button) instead of dragging the user back on every word. Transport actions
  // (play/resume, next/prev, rewind/forward, jump) re-attach it.
  function isScratchRoot() {
    return !!(wrappedRoot && wrappedRoot.hasAttribute && wrappedRoot.hasAttribute("data-sc-temp"));
  }
  function readingAnchorEl() {
    const wordEl = currentWord >= 0 ? words[currentWord]?.el : null;
    if (wordEl && wordEl.isConnected) return wordEl;
    const sentence = sentences[currentSentence];
    const startEl = sentence ? words[sentence.wordStart]?.el : null;
    return startEl && startEl.isConnected ? startEl : null;
  }
  function viewportMetrics() {
    return {
      vh: window.innerHeight || document.documentElement.clientHeight || 0,
      vw: window.innerWidth || document.documentElement.clientWidth || 0,
    };
  }
  // Distance in px from the element to the viewport (0 = at least partly visible).
  function viewportDistance(el) {
    const r = el.getBoundingClientRect();
    const { vh, vw } = viewportMetrics();
    const dy = r.bottom < 0 ? -r.bottom : (r.top > vh ? r.top - vh : 0);
    const dx = r.right < 0 ? -r.right : (r.left > vw ? r.left - vw : 0);
    return dx + dy;
  }
  function fullyInViewport(el) {
    const r = el.getBoundingClientRect();
    const { vh, vw } = viewportMetrics();
    return r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
  }
  function setFollowScroll(on, { scroll = false, force = false, el = null } = {}) {
    followScroll = !!on;
    readingDistanceFloor = Infinity;
    lastScrolledWord = -1;
    if (followScroll && scroll) scrollWordIntoView(el || readingAnchorEl(), force);
    try { renderPanel(); } catch {}
  }
  // On any scroll while reading: detach once the viewport has clearly moved
  // away from the reading word; re-attach when the user scrolls back onto it.
  function evaluateFollowScroll() {
    if (!playing || !settings.autoScroll || isScratchRoot()) return;
    const el = readingAnchorEl();
    if (!el) return;
    if (!followScroll) {
      if (fullyInViewport(el)) setFollowScroll(true);
      return;
    }
    const d = viewportDistance(el);
    if (d <= readingDistanceFloor) { readingDistanceFloor = d; return; }
    if (d - readingDistanceFloor > Math.max(64, viewportMetrics().vh * 0.1)) setFollowScroll(false);
  }
  function scrollWordIntoView(el, force = false) {
    if (!el || !followScroll || !settings.autoScroll || isScratchRoot()) return;
    try {
      const r = el.getBoundingClientRect();
      const { vh } = viewportMetrics();
      const d = viewportDistance(el);
      if (d <= readingDistanceFloor) readingDistanceFloor = d;
      if (!force && r.top >= 80 && r.bottom <= vh - 80) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {}
  }

  // ---- auto speed up ----
  function countConsumed(wordIndex) {
    if (consumedWords.has(wordIndex)) return;
    consumedWords.add(wordIndex);
    wordsConsumedSinceSpeedChange++;
    if (!settings.autoSpeedUp) return;
    if (Math.floor(Number(settings.autoSpeedUpEvery) || 0) > 0) return;   // sentence-based mode handles it in advance()
    const max = settings.autoSpeedMax ?? settings.maxSpeed ?? 5;
    if (settings.speed >= max) return;
    if (wordsConsumedSinceSpeedChange >= autoSpeedThreshold(settings.speed)) {
      setSpeed(settings.speed + (settings.speedStep || 0.05), /*auto*/ true);
      wordsConsumedSinceSpeedChange = 0;
    }
  }

  function setSpeed(v, auto = false) {
    const max = settings.maxSpeed ?? 5;
    const min = settings.minSpeed ?? 0.25;
    settings.speed = clamp(round2(v), min, max);
    if (!auto) { wordsConsumedSinceSpeedChange = 0; sentencesSinceSpeedChange = 0; }
    if (audio) audio.playbackRate = settings.speed;
    pumpPrefetch();   // speed changes prefetch target
    renderMiniPipeline();
    persistSpeed();
    broadcast();
  }
  function round2(x) { return Math.round(x * 100) / 100; }
  function persistSpeed() { setStorage({ speed: settings.speed }); }

  // ---- sentence-level playback (self-hosted engine) ----
  async function playSentence(idx, offsetSeconds = 0, startWord = null) {
    const sentence = sentences[idx];
    if (!sentence) { finish(); return; }
    currentSentence = idx;

    const a = ensureAudio();

    let result = null; let synthErr = null;
    const cacheHit = synthCache.has(idx);
    const currentRenderGeneration = renderGeneration;
    const sentenceRenderStartedAtMs = performance.now();
    try {
      // sentence `idx` itself is requested FIRST; prefetch-ahead comes after so
      // ordered backends (single-thread WASM, cloud queues) serve it first.
      const currentPromise = cacheHit ? synthCache.get(idx) : synthesize(sentence.text);
      if (cacheHit) {
        markSentence(idx, sentenceMeta.get(idx)?.status === "ready" ? "ready" : "rendering", { source: "cache", cacheHit: true });
      } else {
        sentenceRenderStartedAt.set(idx, sentenceRenderStartedAtMs);
        markSentence(idx, "rendering", { source: "current", cacheHit: false, renderStartedAt: new Date().toISOString() });
      }
      pumpPrefetch();                // top up buffer: one at a time, in order, X + ceil(X*speed) ahead
      result = await currentPromise;
      if (!playing || currentRenderGeneration !== renderGeneration) return;
      trimSynthCache(idx);
    } catch (e) { synthErr = e; console.warn("[SpeechClone] synthesize failed", e); result = null; }
    if (!playing || currentRenderGeneration !== renderGeneration) return;
    if (!result || !result.blob) { // synthesis failed / no audio
      consecutiveFailures++;
      const providerError = synthErr?.message || synthErr || lastSynthesisError || "no audio returned";
      lastSynthesisError = scrubDebugString(providerError || "no audio returned");
      markSentence(idx, "failed", { error: lastSynthesisError, consecutiveFailures, synthesisMs: Math.round(performance.now() - sentenceRenderStartedAtMs) });
      // Don't silently skip a failed sentence; stop after N in a row (provider down / CSP / model / rate-limit).
      if (consecutiveFailures >= maxConsecutiveFailures) {
        console.error(`[SpeechClone] stopping after ${consecutiveFailures} failed sentences in a row at ${idx}. Provider error:`, providerError, "Check provider/voice/server; sentence retained.", sentence.text.slice(0, 120));
        finish(); return;
      }
      console.warn("[SpeechClone] no audio for sentence", idx, synthErr?.message || synthErr || "", `(${consecutiveFailures}/${maxConsecutiveFailures})`);
      advance(); return;
    }
    consecutiveFailures = 0;       // got audio
    const renderingInfo = {
      cacheHit, source: cacheHit ? "cache" : "current", renderedAt: new Date().toISOString(),
      audioBytes: result.blob.size || 0, marksCount: Array.isArray(result.marks) ? result.marks.length : 0,
    };
    if (!cacheHit) renderingInfo.synthesisMs = Math.round(performance.now() - sentenceRenderStartedAtMs);
    markSentence(idx, "playing", renderingInfo);

    // swap audio source
    if (currentObjectUrl) { try { URL.revokeObjectURL(currentObjectUrl); } catch {} }
    currentObjectUrl = URL.createObjectURL(result.blob);
    a.src = currentObjectUrl;
    a.playbackRate = settings.speed;

    await waitForLoaded(a);
    if (!playing || currentRenderGeneration !== renderGeneration) return;
    // `src.load()` / new-source setup can reset media rate; re-apply per-block
    // rate after metadata, not only before loading. Keep pitch stable.
    a.playbackRate = clamp(Number(settings.speed) || 1, settings.minSpeed ?? 0.25, settings.maxSpeed ?? 5);
    try { a.preservesPitch = true; a.webkitPreservesPitch = true; } catch {}
    const duration = isFinite(a.duration) ? a.duration : 0;

    // build schedule
    const marks = scheduleFromMarks(sentence, result.marks);
    schedule = marks || scheduleForSentence(sentence, duration);
    scheduleSentence = idx;
    { const m = sentenceMeta.get(idx) || {}; sentenceMeta.set(idx, { ...m, audioDuration: duration, scheduleLength: schedule.length, scheduleSource: marks ? "marks" : "estimated" }); }

    setSentenceHighlight(sentence);
    // seek to a particular word / offset
    if (startWord != null) {                     // click-a-word
      const hit = schedule.find((w) => w.i === startWord);
      if (hit) { try { a.currentTime = clamp(hit.start, 0, Math.max(0, (duration || hit.end) - 0.01)); } catch {} }
      currentWord = -1; setWordHighlight(startWord);
    } else if (offsetSeconds > 0) { try { a.currentTime = clamp(offsetSeconds, 0, Math.max(0, duration - 0.01)); } catch {} }

    startRaf();
    try { await a.play(); } catch (e) { 
      if (!playing || currentRenderGeneration !== renderGeneration) return;
      const playError = e?.name ? `${e.name}: ${e.message || ""}`.trim() : String(e || "audio.play() failed");
      lastSynthesisError = scrubDebugString(playError);
      console.warn("[SpeechClone] play()", playError, {
        name: e?.name || null, message: e?.message || null, code: e?.code ?? null,
        audioErrorCode: a.error?.code ?? null, audioErrorMessage: a.error?.message || null,
        readyState: a.readyState, networkState: a.networkState, duration: a.duration,
        blobType: result?.blob?.type || null, blobSize: result?.blob?.size ?? null, sentence: idx,
      });
      markSentence(idx, "failed", { error: playError, audioErrorCode: a.error?.code ?? null, audioErrorMessage: scrubDebugString(a.error?.message || "") }); advance(); return; 
    }
    if (!playing || currentRenderGeneration !== renderGeneration) return;
    paused = false; broadcast();
  }

  function waitForLoaded(a) {
    // Reused HTMLAudioElement often still has previous sentence's readyState +
    // duration. Never infer that the *new* src is loaded; wait for new metadata
    // (or error/timeout), and read duration only after `loadedmetadata`.
    return new Promise((resolve) => {
      let finished = false;
      const done = () => { 
        if (finished) return; finished = true; 
        a.removeEventListener("loadedmetadata", done); a.removeEventListener("error", done); resolve(); 
      };
      a.addEventListener("loadedmetadata", done);
      a.addEventListener("error", done);
      setTimeout(done, 4000);
      // `src` may already have started loading; restarting after listeners are
      // attached guarantees `loadedmetadata`/`error` cannot be missed.
      try { a.load(); } catch { done(); }
    });
  }

  function startRaf() {
    if (rafId) cancelAnimationFrame(rafId);
    const tick = () => {
      if (!playing) return;
      if (audio && scheduleSentence === currentSentence && schedule.length) {
        const t = audio.currentTime;
        // current word
        let idx = schedule[schedule.length - 1].i;
        for (const w of schedule) { if (t < w.end) { idx = w.i; break; } }
        if (t < schedule[0].start) idx = schedule[0].i;
        if (idx !== currentWord) setWordHighlight(idx);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function onSentenceEnd() { if (playing && !paused) advance(); }
  function maybeAutoSpeedBySentence() {
    if (!settings.autoSpeedUp) return;
    const every = Math.floor(Number(settings.autoSpeedUpEvery) || 0);
    if (every <= 0) return;                       // adaptive word-based mode
    const max = settings.autoSpeedMax ?? settings.maxSpeed ?? 5;
    if (settings.speed >= max) return;
    sentencesSinceSpeedChange++;
    if (sentencesSinceSpeedChange >= every) {
      sentencesSinceSpeedChange = 0;
      setSpeed(settings.speed + (settings.speedStep || 0.05), /*auto*/ true);
    }
  }
  function advance() {
    const finished = currentSentence >= 0 && sentenceMeta.get(currentSentence)?.status !== "failed";
    if (finished) markSentence(currentSentence, "played", { playedAt: new Date().toISOString() });
    if (finished) maybeAutoSpeedBySentence();
    const next = currentSentence + 1;
    if (next < sentences.length) { if (engine === "browser") speakSentenceBrowser(next); else playSentence(next); }
    else finish();
  }

  // ---- browser speechSynthesis engine ----
  let browserUtterance = null;
  function speakSentenceBrowser(idx) {
    const sentence = sentences[idx];
    if (!sentence) { finish(); return; }
    currentSentence = idx;
    const synth = window.speechSynthesis;
    // prevent our own cancel() from triggering an extra advance
    if (browserUtterance) { browserUtterance.onend = null; browserUtterance.onerror = null; }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(sentence.text);
    u.rate = clamp(settings.speed, 0.1, 10);
    u.pitch = 1; u.volume = 1;
    const voice = pickBrowserVoice();
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    setSentenceHighlight(sentence);
    markSentence(idx, "playing", { engine: "browser", source: "browser", renderedAt: new Date().toISOString() });
    // schedule estimate as fallback; onboundary overrides
    schedule = scheduleForSentence(sentence, estimateDurationSeconds(sentence.text, u.rate));
    scheduleSentence = idx;
    { const m = sentenceMeta.get(idx) || {}; sentenceMeta.set(idx, { ...m, scheduleLength: schedule.length, scheduleSource: "estimated" }); }
    u.onboundary = (ev) => {
      if (ev.name && ev.name !== "word") return;
      nativeBoundaryAt = performance.now();
      // map charIndex -> word in sentence
      const w = charIndexToWord(sentence, ev.charIndex || 0);
      if (w != null) setWordHighlight(w);
    };
    u.onend = () => { if (playing && !paused) advance(); };
    u.onerror = (ev) => { markSentence(idx, "failed", { error: ev?.error || ev?.message || "speechSynthesis error" }); if (playing && !paused) advance(); };
    browserUtterance = u;
    synth.speak(u);
    // kick estimated highlight if no boundary events fire
    startBrowserEstimate(idx);
    paused = false; broadcast();
  }

  function startBrowserEstimate(idx) {
    // lightweight estimator; canceled when onboundary drives words
    const sentence = sentences[idx];
    if (!sentence) return;
    const synth = window.speechSynthesis;
    const total = estimateDurationSeconds(sentence.text, settings.speed);
    const sched = scheduleForSentence(sentence, total);
    const startedAt = performance.now();
    const tick = () => {
      if (!playing || paused || currentSentence !== idx || engine !== "browser") return;
      const t = (performance.now() - startedAt) / 1000;
      if (!synth.speaking) return;
      let wordIdx = sched.length ? sched[sched.length - 1].i : sentence.wordStart;
      for (const w of sched) { if (t < w.end) { wordIdx = w.i; break; } }
      // only override if no native boundary has fired recently
      setWordHighlightSoft(wordIdx);
      setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  }
  let nativeBoundaryAt = 0;
  function setWordHighlightSoft(i) {
    if (performance.now() - nativeBoundaryAt < 250) return; // native boundary wins
    setWordHighlight(i);
  }

  function estimateDurationSeconds(text, rate) {
    // ~200 wpm baseline; chars/5 ~= words; punctuation adds pause
    const words = Math.max(1, (text.match(/\S+/g) || []).length);
    const pauses = (text.match(/[.!?…]/g) || []).length * 0.18 + (text.match(/[,;:]/g) || []).length * 0.08;
    return (words / 3.3 + pauses) / clamp(rate || 1, 0.25, 5);
  }

  function charIndexToWord(sentence, charIndex) {
    // map char index in sentence.text -> global word index
    const text = sentence.text;
    let pos = 0;
    for (let i = sentence.wordStart; i <= sentence.wordEnd; i++) {
      const wtext = words[i].text;
      const idx = text.indexOf(wtext, pos);
      const start = idx < 0 ? pos : idx;
      const end = start + wtext.length;
      if (charIndex < end) return i;
      pos = end;
    }
    return sentence.wordEnd;
  }

  function pickBrowserVoice() {
    try {
      const voices = window.speechSynthesis.getVoices() || [];
      if (!settings.voice) return null;
      return voices.find((v) => v.name === settings.voice || v.voiceURI === settings.voice) || null;
    } catch { return null; }
  }

  // ------------------------------------------------------- favorite voices
  function voiceKey(provider, voice) { return `${provider || "browser"}:${voice || ""}`; }
  function favs() { return Array.isArray(settings.favoriteVoices) ? settings.favoriteVoices : []; }
  function currentProvider() { return settings.provider || "browser"; }
  function effectiveVoice() {
    if (settings.voice) return settings.voice;
    const p = currentProvider();
    if (p === "embedded") return "af_heart";
    if (p === "supertonic") return "M1";
    return "";
  }
  function isFavorite(provider = currentProvider(), voice = effectiveVoice()) {
    const k = voiceKey(provider, voice);
    return favs().some((f) => voiceKey(f.provider, f.voice) === k);
  }
  async function persistFavorites(list) {
    settings.favoriteVoices = list;
    await setStorage({ favoriteVoices: list });
    renderPanel();
  }
  async function toggleFavoriteVoice() {
    const provider = currentProvider();
    const voice = effectiveVoice();
    const k = voiceKey(provider, voice);
    const cur = favs().slice();
    const i = cur.findIndex((f) => voiceKey(f.provider, f.voice) === k);
    if (i >= 0) cur.splice(i, 1);
    else cur.push({ provider, voice, label: voice || "System default" });
    await persistFavorites(cur);
  }
  async function setVoiceFavorite(f) {
    if (!f) return;
    const changed = currentProvider() !== (f.provider || "browser") || (settings.voice || "") !== (f.voice || "");
    settings.provider = f.provider || "browser";
    settings.voice = f.voice || "";
    resolveEngine();
    await setStorage({ provider: settings.provider, voice: settings.voice });
    if (changed && playing && currentSentence >= 0) { clearSynthCache("voice-change"); jump(currentSentence); }
    renderPanel();
  }
  async function cycleFavorite(dir = 1) {
    const list = favs();
    if (!list.length) { broadcast(); return; }  // nothing to toggle; no-op
    const k = voiceKey(currentProvider(), effectiveVoice());
    const cur = list.findIndex((f) => voiceKey(f.provider, f.voice) === k);
    let next;
    if (cur < 0) next = dir > 0 ? list[0] : list[list.length - 1];
    else next = list[(cur + dir + list.length) % list.length];
    await setVoiceFavorite(next);
  }

  // ------------------------------------------------------------- transport
  function claimSingleReading() {
    if (!EXT || !EXT.runtime) return;
    try { const p = EXT.runtime.sendMessage({ type: "sc-claim-reading", target: "background" }); if (p?.catch) p.catch(()=>{}); } catch {}
  }
  function releaseSingleReading() {
    if (!EXT || !EXT.runtime) return;
    try { const p = EXT.runtime.sendMessage({ type: "sc-release-reading", target: "background" }); if (p?.catch) p.catch(()=>{}); } catch {}
  }
  function startReading(source, blockIndex = 0) {
    if (!siteEnabled) return;
    stopReading(false);
    claimSingleReading();
    resetSentencePipeline(source || "page");
    playing = true; paused = false; consecutiveFailures = 0;
    startDomWatch();   // after stopReading(false), which stops any previous watch
    lastSynthesisError = null;
    consumedWords = new Set(); wordsConsumedSinceSpeedChange = 0; sentencesSinceSpeedChange = 0;
    engineStatusText = ""; renderEngineStatus();
    state.source = source;
    setFollowScroll(true);   // a fresh reading starts from the top of the follow state
    if (engine === "browser") {
      // find first sentence at/after blockIndex
      const startIdx = sentences.findIndex((s) => s.blockIndex >= blockIndex);
      speakSentenceBrowser(startIdx >= 0 ? startIdx : 0);
    } else {
      const startIdx = sentences.findIndex((s) => s.blockIndex >= blockIndex);
      playSentence(startIdx >= 0 ? startIdx : 0);
    }
  }

  function togglePlay() {
    if (!playing) { startReading(state.source || "page"); return; }
    if (paused) resume(); else pause();
  }
  function pause() {
    paused = true;
    if (engine === "browser") { try { window.speechSynthesis.pause(); } catch {} }
    else if (audio) { try { audio.pause(); } catch {} }
    renderMiniPipeline(); broadcast();
  }
  function resume() {
    paused = false;
    if (engine === "browser") { try { window.speechSynthesis.resume(); } catch {} }
    else if (audio) { audio.play().catch(() => {}); }
    setFollowScroll(true, { scroll: true });   // back from pause: re-attach + return to the reading position
    renderMiniPipeline(); broadcast();
  }

  function stopReading(restore = true) {
    playing = false; paused = false;
    stopDomWatch();
    if (rafId) cancelAnimationFrame(rafId); rafId = null;
    try { if (browserUtterance) { browserUtterance.onend = null; browserUtterance.onerror = null; } window.speechSynthesis.cancel(); } catch {}
    browserUtterance = null;
    if (audio) { try { audio.pause(); } catch {} try { audio.removeAttribute("src"); } catch {} }
    if (currentObjectUrl) { try { URL.revokeObjectURL(currentObjectUrl); } catch {} currentObjectUrl = null; }
    clearWordHighlights(); clearHover();
    currentSentence = -1; currentWord = -1; schedule = []; scheduleSentence = -1; lastScrolledWord = -1;
    clearSynthCache("stop");
    sentenceMeta.clear(); sentenceRenderStartedAt.clear();   // stop discards ready, rendering, queued + complete + failed state
    consecutiveFailures = 0; lastSynthesisError = null;
    engineStatusText = ""; renderEngineStatus();
    releaseSingleReading();
    if (restore) restoreDom();
    setFollowScroll(true);
    renderMiniPipeline(); broadcast();
  }

  function finish() {
    stopReading(true);
  }

  function rewind() {
    const n = settings.rewindSeconds ?? 10;
    if (engine === "browser") { // can't seek speechSynthesis; restart sentence
      if (currentSentence >= 0) { speakSentenceBrowser(currentSentence); setFollowScroll(true, { scroll: true }); } return;
    }
    if (audio) audio.currentTime = clamp(audio.currentTime - n, 0, audio.duration || 0);
    setFollowScroll(true, { scroll: true });
  }
  function forward() {
    const n = settings.forwardSeconds ?? 10;
    if (engine === "browser") { if (currentSentence >= 0) { speakSentenceBrowser(currentSentence + 1); setFollowScroll(true, { scroll: true }); } return; }
    if (audio) {
      const dur = audio.duration || 0;
      if (audio.currentTime + n >= dur - 0.05) { setFollowScroll(true, { scroll: true }); advance(); return; }
      audio.currentTime = clamp(audio.currentTime + n, 0, dur);
    }
    setFollowScroll(true, { scroll: true });
  }
  function prevSentence() { if (currentSentence > 0) jump(currentSentence - 1); else jump(0); }
  function nextSentence() { if (currentSentence + 1 < sentences.length) jump(currentSentence + 1); }
  function jump(idx) {
    idx = clamp(idx, 0, Math.max(0, sentences.length - 1));
    const sentence = sentences[idx];
    setFollowScroll(true, { scroll: true, force: true, el: sentence ? words[sentence.wordStart]?.el : null });
    if (engine === "browser") speakSentenceBrowser(idx); else playSentence(idx);
  }

  // Click / seek to a specific WORD (not just sentence). 
  //  - audio (embedded/selfhosted/cloud): start sentence at word, `audio.currentTime`
  //    set to that word's scheduled start; if already in this sentence, seek. 
  //  - browser speechSynthesis can't seek inside an utterance; restart sentence
  //    (or read from word where supported; my clone restarts sentence). 
  function jumpToWord(wordIndex) {
    if (!playing) { claimSingleReading(); playing = true; }             // allow click-to-start when idle
    paused = false;
    wordIndex = clamp(wordIndex, 0, Math.max(0, words.length - 1));
    const w = words[wordIndex]; if (!w) return;
    const sIdx = clamp(w.sentence ?? 0, 0, Math.max(0, sentences.length - 1));
    const sentence = sentences[sIdx]; if (!sentence) return;
    setFollowScroll(true, { scroll: true, force: true, el: w.el });     // clicking a word re-attaches the scroll

    if (engine === "browser") { jump(sIdx); return; }   // sentence-level seek only

    if (currentSentence === sIdx && scheduleSentence === sIdx && schedule.length) {
      const hit = schedule.find((x) => x.i === wordIndex);
      if (hit && audio) { try { audio.currentTime = clamp(hit.start, 0, (audio.duration || hit.end)); } catch {} }
      currentWord = -1; setWordHighlight(wordIndex);
      return;
    }
    // `playSentence` `startWord` seeks after schedule built
    playSentence(sIdx, 0, wordIndex);
  }

  // --------------------------------------------------------- DOM wrapping
  function prepare(root, raw, blockOrder) {
    wrappedRoot = root;
    const { words: w, blocks: b } = wrapWords(raw, blockOrder);
    words = w; blocks = b;
    sentences = buildSentences(words);
    applyStyleVars();
    if (settings.dyslexicFont) root.classList.add(`${NS}-dyslexic`);
    if (settings.showPlayButtons) injectPlayButtons();
    wireWordInteractions();
  }

  // ---- click-to-listen + hover overlay ---------------------------------
  function wordIndexFromEvent(target) {
    if (!target || !target.closest) return -1;
    const wEl = target.closest(`.${NS}-word`);
    if (!wEl || !wrappedRoot || !wrappedRoot.contains(wEl)) return -1;
    return words.findIndex((w) => w.el === wEl);
  }
  let hoveredWordEls = [];
  let hoveredWord = -1;
  function clearHover() {
    for (const el of hoveredWordEls) el.classList.remove(`${NS}-hover-word`, `${NS}-in-hover`, `${NS}-hover-sentence`);
    hoveredWordEls = []; hoveredWord = -1;
  }
  function hoverWord(wordIndex) {
    clearHover();
    if (wordIndex < 0) return;
    hoveredWord = wordIndex;
    const w = words[wordIndex]; if (!w) return;
    const sIdx = w.sentence ?? 0;
    const sentence = sentences[sIdx];
    // word-level hover + sentence-level hover overlay
    if (w.el) { w.el.classList.add(`${NS}-hover-word`); hoveredWordEls.push(w.el); }
    if (sentence) {
      for (let i = sentence.wordStart; i <= sentence.wordEnd; i++) {
        const el = words[i] && words[i].el;
        if (el) { el.classList.add(`${NS}-in-hover`); hoveredWordEls.push(el); }
      }
    }
  }
  let wiredRoot = null;
  let wiredAbort = null;
  function wireWordInteractions() {
    if (!wrappedRoot || wiredRoot === wrappedRoot) return;   // attach once per root
    if (wiredAbort) { try { wiredAbort.abort(); } catch {} }  // and remove the previous set
    wiredAbort = new AbortController();
    const signal = wiredAbort.signal;
    wiredRoot = wrappedRoot;
    // CLICK any word -> jump + read from there
    wrappedRoot.addEventListener("click", (e) => {
      if (!settings.clickToListen) return;
      // ignore clicks on my own injected buttons
      if (e.target && e.target.closest && e.target.closest(`.${NS}-play-btn, .sc-player`)) return;
      const i = wordIndexFromEvent(e.target);
      if (i < 0) return;
      e.preventDefault(); e.stopPropagation();
      jumpToWord(i);
    }, { capture: true, signal });   // capture: beat page handlers in apps like Gmail
    // HOVER overlay + quick jump target
    wrappedRoot.addEventListener("mouseover", (e) => {
      if (!settings.hoverToListen) return;
      const i = wordIndexFromEvent(e.target);
      if (i !== hoveredWord) hoverWord(i);
    }, { signal });
    wrappedRoot.addEventListener("mouseout", (e) => {
      if (!settings.hoverToListen) return;
      const i = wordIndexFromEvent(e.target);
      if (i < 0) return;
      const rel = e.relatedTarget;
      const toI = rel ? wordIndexFromEvent(rel) : -1;
      if (toI !== hoveredWord) clearHover();
    }, { signal });
  }

  function injectPlayButtons() {
    for (const blk of blocks) {
      const el = blk.el;
      if (!el || el.querySelector(`.${NS}-play-btn`)) continue;
      // skip tiny blocks
      if ((el.textContent || "").trim().length < 2) continue;
      const btn = document.createElement("button");
      btn.className = `${NS}-play-btn`;
      btn.setAttribute("aria-label", "Play from here");
      btn.type = "button";
      btn.textContent = "▶";
      btn.addEventListener("click", (e) => {
        e.stopPropagation(); e.preventDefault();
        if (!playing) prepareAndStart("block", blk.blockIndex);
        else jump(sentences.findIndex((s) => s.blockIndex === blk.blockIndex));
      });
      try { el.insertBefore(btn, el.firstChild); } catch {}
    }
  }

  function hexToRgba(color, alpha) {
    let c = String(color || "").trim().replace(/^#/, "");
    if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
    if (!/^[0-9a-f]{6}$/i.test(c)) return `rgba(255,224,102,${alpha})`;
    const n = parseInt(c, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  function activeHighlightProfile() {
    const list = Array.isArray(settings.highlightProfiles) ? settings.highlightProfiles : [];
    const i = Math.max(0, Math.min(list.length - 1, Math.floor(Number(settings.highlightProfile) || 0)));
    const p = list[i] || {};
    return { word: p.word || "#ffe066", sentence: p.sentence || p.word || "#ffe066" };
  }
  // Pick black/white text for a highlight color so words stay readable on dark
  // pages (the original adjusts the highlight per theme; contrast is simpler).
  function relativeLuminance(color) {
    let c = String(color || "").trim().replace(/^#/, "");
    if (c.length === 3) c = c.split("").map((ch) => ch + ch).join("");
    if (!/^[0-9a-f]{6}$/i.test(c)) return 0.5;
    const n = parseInt(c, 16);
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
  }
  function contrastInk(color) { return relativeLuminance(color) > 0.4 ? "#111111" : "#ffffff"; }
  function applyStyleVars() {
    const rootEl = document.documentElement;
    const p = activeHighlightProfile();
    rootEl.style.setProperty("--sc-word-color", p.word);
    rootEl.style.setProperty("--sc-word-ink", contrastInk(p.word));
    rootEl.style.setProperty("--sc-sentence-color", hexToRgba(p.sentence, 0.35));
  }

  function restoreDom() {
    stopDomWatch();
    clearHover();
    try { wiredAbort?.abort(); } catch {}
    wiredAbort = null;
    if (wrappedRoot) {
      if (wrappedRoot.hasAttribute && wrappedRoot.hasAttribute("data-sc-temp")) {
        try { wrappedRoot.remove(); } catch {}
      } else {
        // Unwrap in place instead of restoring an innerHTML snapshot: Gmail
        // (and other live apps) keep mutating the subtree while we read, so a
        // snapshot would revert their changes -- or, when the element is
        // reused for another message, paste the old message over the new one.
        try { for (const b of wrappedRoot.querySelectorAll(`.${NS}-play-btn`)) b.remove(); } catch {}
        const parents = new Set();
        for (const w of words) {
          const el = w.el;
          if (!el || !el.isConnected) continue;
          const parent = el.parentNode;
          if (!parent) continue;
          try { parent.replaceChild(document.createTextNode(el.textContent || ""), el); parents.add(parent); } catch {}
        }
        for (const p of parents) { try { p.normalize(); } catch {} }
        try { wrappedRoot.classList.remove(`${NS}-dyslexic`); } catch {}
      }
    }
    wrappedRoot = null; words = []; sentences = []; blocks = []; wiredRoot = null;
  }

  // ---- live pages: notice when the reading root gets re-rendered -----------
  let domObserver = null, rescanTimer = null, rescanning = false;
  function startDomWatch() {
    stopDomWatch();
    if (!wrappedRoot || typeof MutationObserver === "undefined") return;
    const expected = words.length;
    domObserver = new MutationObserver(() => {
      if (rescanTimer) return;
      rescanTimer = setTimeout(() => {
        rescanTimer = null;
        if (!wrappedRoot) return;
        const live = wrappedRoot.isConnected ? wrappedRoot.querySelectorAll(`.${NS}-word`).length : 0;
        // root gone, hidden (Gmail keeps old message bodies in the DOM), or re-rendered
        if (!wrappedRoot.isConnected || isHidden(wrappedRoot) || (expected > 0 && live < expected * 0.5)) {
          rescanReading().catch((e) => console.warn("[SpeechClone] rescan failed", e));
        }
      }, 500);
    });
    try { domObserver.observe(document.body || document.documentElement, { childList: true, subtree: true }); } catch {}
    // visibility toggles are attribute changes, not childList ones
    try { domObserver.observe(wrappedRoot, { attributes: true, attributeFilter: ["style", "class", "hidden", "aria-hidden"] }); } catch {}
  }
  function stopDomWatch() {
    if (domObserver) { try { domObserver.disconnect(); } catch {} domObserver = null; }
    if (rescanTimer) { clearTimeout(rescanTimer); rescanTimer = null; }
  }
  // The page replaced the content we were reading: rebuild from the new DOM
  // and continue at the closest sentence instead of highlighting detached nodes.
  let rescanTimes = [];
  async function rescanReading() {
    if (rescanning || !playing || !wrappedRoot) return;
    const now = Date.now();
    rescanTimes = rescanTimes.filter((t) => now - t < 10000);
    if (rescanTimes.length >= 5) { stopReading(true); return; }  // page keeps thrashing: bail out cleanly
    rescanTimes.push(now);
    rescanning = true;
    try {
      const wasPaused = paused;
      const anchor = sentences[currentSentence]?.text || "";
      stopReading(true);                 // cuts audio, clears the pipeline, unwraps what is left
      if (settingsReady) await settingsReady;
      const root = pickRoot();
      const { raw, blockOrder } = buildWordList(root);
      if (!raw.length) return;
      prepare(root, raw, blockOrder);
      startDomWatch();
      let idx = -1;
      if (anchor) {
        idx = sentences.findIndex((s) => s.text === anchor);
        if (idx < 0) idx = sentences.findIndex((s) => s.text.startsWith(anchor.slice(0, 40)));
      }
      if (idx < 0) idx = 0;   // different content: read the new page from the top
      claimSingleReading();
      resetSentencePipeline("rescan");
      playing = true; paused = false; consecutiveFailures = 0;
      if (engine === "browser") speakSentenceBrowser(idx);
      else playSentence(idx).finally(() => { if (wasPaused && playing) pause(); });
      broadcast();
    } finally { rescanning = false; }
  }

  // ------------------------------------------------- prepare + start entry
  async function prepareAndStart(source, blockIndex = 0, rootOverride = null, explicitRaw = null) {
    if (settingsReady) await settingsReady;   // don't start with DEFAULTS before storage has loaded
    if (!siteEnabled) return;
    // If called again while reading, restart cleanly.
    if (wrappedRoot) restoreDom();
    const root = rootOverride || pickRoot();
    let raw, blockOrder;
    if (explicitRaw) { ({ raw, blockOrder } = explicitRaw); }
    else { ({ raw, blockOrder } = buildWordList(root)); }
    if (!raw.length) return;
    prepare(root, raw, blockOrder);
    startReading(source, blockIndex);
  }

  function readSelection() {
    const sel = window.getSelection && window.getSelection();
    const text = sel ? sel.toString().trim() : "";
    if (!text) { prepareAndStart("page"); return; }
    startSelectionReading(text);
  }

  // Reading a selection: synthesize from the selected text. We render it in an
  // off-screen scratch container so we still get word timing; in-page highlight
  // of arbitrary selections is best-effort.
  function startSelectionReading(text) {
    if (!siteEnabled) return;
    if (wrappedRoot) restoreDom();
    const tmpRoot = document.createElement("div");
    tmpRoot.setAttribute("data-sc-temp", "1");
    tmpRoot.style.cssText = "position:fixed;left:-99999px;top:0;width:1px;height:1px;overflow:hidden;";
    tmpRoot.textContent = text;
    document.body.appendChild(tmpRoot);
    const { raw, blockOrder } = buildWordList(tmpRoot);
    if (!raw.length) { tmpRoot.remove(); return; }
    prepare(tmpRoot, raw, blockOrder);
    startReading("selection");
  }

  // ------------------------------------------------------------- side UI
  function buildPanel() {
    if (panelHost) return;
    panelHost = document.createElement("div");
    panelHost.className = `${NS}-player`;
    panelHost.style.position = "fixed";
    panelHost.style.zIndex = "2147483647";
    const shadow = panelHost.attachShadow({ mode: "open" });
    panelRoot = shadow;
    shadow.innerHTML = `
      <style>${PANEL_CSS}</style>
      <div id="panel" class="panel ${settings.panelCollapsed ? "collapsed" : ""}">
        <div id="header" class="header" title="Drag to move">
          <button id="miniPlay" class="icon mini-play" title="Play/Pause">▶</button>
          <button id="miniFollow" class="icon follow-icon" title="Back to reading" hidden>⌖</button>
          <span class="title">SpeechClone</span>
          <span class="spacer"></span>
          <button id="collapse" class="icon" title="Minimize">–</button>
          <button id="close" class="icon" title="Stop & close">×</button>
        </div>
        <div class="body">
          <div class="row status" id="status">idle</div>
          <div class="status engine-status" id="engineStatus"></div>
          <div class="status" id="pipelineSummary">rendering 0 · queued 0 · in stock 0/0 · pending</div>
          <div class="status pipeline-list" id="renderingList">Rendering: —</div>
          <div class="status pipeline-list" id="queueList">Queued to render: —</div>
          <div id="pipeline" class="mini-pipeline" aria-label="Sentence buffering/complete pipeline" title="Pending · queued · rendering · ready · playing · complete · failed · discarded. Hover sentences for details."></div>
          <button id="follow" class="follow-btn" title="Scroll back to what is being read" hidden>⌖ Back to reading</button>
          <div class="row controls">
            <button id="prev" class="icon" title="Previous sentence">⏮</button>
            <button id="rewind" class="icon" title="Rewind">⏪</button>
            <button id="play" class="icon big" title="Play/Pause">▶</button>
            <button id="forward" class="icon" title="Forward">⏩</button>
            <button id="next" class="icon" title="Next sentence">⏭</button>
            <button id="stop" class="icon" title="Stop">⏹</button>
          </div>
          <div class="row speed">
            <label>Speed</label>
            <input id="speed" type="range" min="0.25" max="5" step="0.05" value="1">
            <span id="speedVal">1.00x</span>
          </div>
        </div>
      </div>`;
    document.documentElement.appendChild(panelHost);
    const $ = (id) => shadow.getElementById(id);

    // dragging
    const panel = $("panel");
    let drag = null;
    $("header").addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      const r = panelHost.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      const w = panelHost.offsetWidth || 0, h = panelHost.offsetHeight || 0;
      const left = clamp(e.clientX - drag.dx, 0, Math.max(0, window.innerWidth - w));
      const top = clamp(e.clientY - drag.dy, 0, Math.max(0, window.innerHeight - h));
      setPanelPos(left, top);
    });
    window.addEventListener("mouseup", () => {
      if (drag) { drag = null; setStorage({ panelPos }); }
    });

    $("collapse").addEventListener("click", () => {
      const c = !panel.classList.contains("collapsed");
      panel.classList.toggle("collapsed", c);
      settings.panelCollapsed = c;
      setStorage({ panelCollapsed: c });
      renderPanel();
      clampPanelIntoView();
    });
    $("close").addEventListener("click", () => { stopReading(true); removePanel(); });
    $("miniPlay").addEventListener("click", togglePlay);
    $("prev").addEventListener("click", prevSentence);
    $("next").addEventListener("click", nextSentence);
    $("rewind").addEventListener("click", rewind);
    $("forward").addEventListener("click", forward);
    $("play").addEventListener("click", togglePlay);
    $("stop").addEventListener("click", () => stopReading(true));
    $("follow").addEventListener("click", () => setFollowScroll(true, { scroll: true, force: true }));
    $("miniFollow").addEventListener("click", () => setFollowScroll(true, { scroll: true, force: true }));
    $("speed").addEventListener("input", (e) => { setSpeed(parseFloat(e.target.value)); });

    renderMiniPipeline();
    restorePanelPos();
    renderPanel();
    clampPanelIntoView();
    window.addEventListener("resize", clampPanelIntoView);
  }

  function setPanelPos(left, top) {
    panelPos = { left, top };
    panelHost.style.left = `${left}px`; panelHost.style.top = `${top}px`;
    panelHost.style.right = "auto"; panelHost.style.bottom = "auto";
  }
  // Keep the whole panel inside the viewport: after dragging, resizing, or
  // switching between the pill and the full panel (their sizes differ a lot).
  function clampPanelIntoView() {
    if (!panelHost || panelHost.style.display === "none") return;
    const r = panelHost.getBoundingClientRect();
    if (!r.width && !r.height) return;
    const maxLeft = Math.max(0, window.innerWidth - r.width);
    const maxTop = Math.max(0, window.innerHeight - r.height);
    const left = Math.min(Math.max(0, r.left), maxLeft);
    const top = Math.min(Math.max(0, r.top), maxTop);
    if (Math.abs(left - r.left) > 0.5 || Math.abs(top - r.top) > 0.5) setPanelPos(left, top);
  }
  function restorePanelPos() {
    if (settings.panelPos && typeof settings.panelPos.left === "number") {
      setPanelPos(settings.panelPos.left, settings.panelPos.top);   // clamped into view after layout
    } else {
      panelHost.style.right = "16px"; panelHost.style.bottom = "16px"; panelHost.style.left = "auto"; panelHost.style.top = "auto";
    }
  }


  let lastMiniPipelineSignature = "";
  const SC_PIPE_ICONS = { playing:"▶", "current-paused":"⏸", ready:"✓", played:"✔", rendering:"⟳", queued:"Q", pending:"·", failed:"✕", pruned:"⌫", cleared:"⌫", current:"▶" };
  const SC_PIPE_CLASS = { playing:"playing", "current-paused":"current-paused", ready:"ready", played:"played", rendering:"rendering", queued:"queued", pending:"pending", failed:"failed", pruned:"pruned", cleared:"pruned" };
  function scSetText(el, value) { if (el && el.textContent !== value) el.textContent = value; }
  function scIndexList(list, max = 28) { return list.length ? list.slice(0, max).map(i=>`#${i + 1}`).join(",") + (list.length > max ? `,+${list.length - max}` : "") : "—"; }
  function renderMiniPipeline() {
    if (!panelRoot) return;
    const $ = (id) => panelRoot.getElementById(id);
    const showDebug = !!(settings.debugEnabled && settings.debugOnPlayer);
    for (const id of ["pipelineSummary", "renderingList", "queueList", "pipeline"]) { const el=$(id); if(el)el.hidden=!showDebug; }
    if (!showDebug) return;
    const box = $("pipeline"); if (!box) return;
    const cur = currentSentence < 0 ? 0 : currentSentence;
    const scheduler = prefetchSchedulerSnapshot();
    const cells = [];
    for (let i = 0; i < sentences.length; i++) {
      const p = pipelineStatus(i, scheduler);
      cells.push({ i, status:p.status, metaStatus:p.metaStatus, inCache:p.inCache, inFlight:p.inFlight, playedAt:p.meta.playedAt || null, preview:sentencePreview(sentences[i]?.text, 90), audioBytes:p.meta.audioBytes || 0, synthesisMs:p.meta.synthesisMs ?? null });
    }
    const counts = {};
    for (const p of cells) counts[p.status] = (counts[p.status] || 0) + 1;
    const renderingIndices = cells.filter(p=>p.status==="rendering").map(p=>p.i).sort((a,b)=>a-b);
    const queuedIndices = scheduler.queuedToRender.slice();
    const readyIndices = cells.filter(p=>p.i>cur && p.inCache && p.status!=="failed").map(p=>p.i).sort((a,b)=>a-b);
    const playedIndices = cells.filter(p=>p.playedAt || p.metaStatus==="played" || p.metaStatus==="pruned").map(p=>p.i);
    const summary = `playing ${counts.playing || 0}${counts["current-paused"] ? ` paused ${counts["current-paused"]}` : ""} · rendering ${renderingIndices.length} · queued ${queuedIndices.length} · ready ${counts.ready || readyIndices.length} · complete ${playedIndices.length} · in stock ${scheduler.schedulerInStock}/${scheduler.targetForward} · target ${scheduler.targetForward} · P ${scheduler.prefetchParallelism} · back ${retainBackCount()} · failed ${(counts.failed || 0)} · pending ${(counts.pending || 0)}`;
    scSetText($("pipelineSummary"), summary);
    scSetText($("renderingList"), `Rendering: ${scIndexList(renderingIndices)}`);
    scSetText($("queueList"), `Queued to render: ${scIndexList(queuedIndices)}${scheduler.waitingToRender.length ? ` · waiting ${scIndexList(scheduler.waitingToRender, 12)}` : ""}${scheduler.nextToRequest.length ? ` · can start ${scIndexList(scheduler.nextToRequest, 12)}` : ""}`);
    const signature = JSON.stringify(cells.map(p=>[p.i,p.status,p.inCache,p.inFlight,p.audioBytes,p.synthesisMs,p.playedAt]));
    if (signature === lastMiniPipelineSignature) return;
    lastMiniPipelineSignature = signature;
    let rendered = [...box.querySelectorAll("span.pipe")];
    if (!cells.length) { box.replaceChildren(); const e=document.createElement("span"); e.className="status"; e.textContent="No active reading pipeline."; box.appendChild(e); return; }
    if (rendered.length !== cells.length || box.querySelector("span.status")) { box.replaceChildren(); rendered=[]; }
    for (let i = 0; i < cells.length; i++) {
      const p = cells[i];
      const cls = SC_PIPE_CLASS[p.status] || p.status || "pending";
      const className = `pipe pipe-${cls}`;
      const icon = SC_PIPE_ICONS[p.status] || "?";
      const title = `#${p.i + 1}/${cells.length} ${p.status}${p.metaStatus ? ` (${p.metaStatus})` : ""}${p.inCache ? " cached" : ""}${p.inFlight ? " in-flight" : ""}${p.audioBytes ? ` ${p.audioBytes}B` : ""}${p.synthesisMs != null ? ` ${p.synthesisMs}ms` : ""}\n${p.preview}`;
      const aria = `Sentence ${p.i + 1}: ${p.status}. ${p.preview}`;
      let cell = rendered[i];
      if (!cell) { cell = document.createElement("span"); box.appendChild(cell); rendered[i]=cell; }
      if (cell.className !== className) cell.className = className;
      if (cell.textContent !== icon) cell.textContent = icon;
      if (cell.title !== title) cell.title = title;
      if (cell.getAttribute("aria-label") !== aria) cell.setAttribute("aria-label", aria);
    }
  }

  function progressPercent(text) {
    const pm = text.match(/(\d{1,3})\s*%/);
    const fm = text.match(/(\d+)\s*\/\s*(\d+)/);
    if (pm && fm && /downloading model/i.test(text)) {
      // model file i/N at p% -> overall progress across all files
      const i = Number(fm[1]), n = Number(fm[2]), p = Number(pm[1]);
      if (n > 0 && i >= 1) return Math.min(100, ((i - 1) + p / 100) / n * 100);
    }
    if (pm) return Math.max(0, Math.min(100, Number(pm[1])));
    if (fm && Number(fm[2]) > 0) return Math.max(0, Math.min(100, Number(fm[1]) / Number(fm[2]) * 100));
    return null;
  }
  function renderEngineStatus() {
    if (!panelRoot) return;
    const el = panelRoot.getElementById("engineStatus");
    if (el) scSetText(el, engineStatusText);
    const panel = panelRoot.getElementById("panel");
    if (panel) {
      const busy = !!engineStatusText;
      const pct = busy ? progressPercent(engineStatusText) : null;
      panel.classList.toggle("busy", busy);
      panel.classList.toggle("indeterminate", busy && pct == null);
      if (pct != null) panel.style.setProperty("--sc-progress", String(pct.toFixed(1)));
      else panel.style.removeProperty("--sc-progress");
    }
  }

  function renderPanel() {
    if (!panelRoot) return;
    const $ = (id) => panelRoot.getElementById(id);
    const panel = $("panel");
    if (panel) {
      panel.classList.toggle("collapsed", !!settings.panelCollapsed);
      const collapse = $("collapse");
      if (collapse) {
        scSetText(collapse, settings.panelCollapsed ? "⛶" : "–");
        collapse.title = settings.panelCollapsed ? "Expand" : "Minimize";
      }
    }
    if (panelHost) panelHost.style.display = (panelVisible && settings.showSidePlayer) ? "block" : "none";
    const playingNow = playing && !paused;
    const playBtn = $("play");
    if (playBtn) scSetText(playBtn, playingNow ? "⏸" : "▶");
    const miniPlay = $("miniPlay");
    if (miniPlay) scSetText(miniPlay, playingNow ? "⏸" : "▶");
    const status = $("status");
    if (status) {
      scSetText(status, !siteEnabled ? "disabled on this site"
        : !playing ? "idle"
        : paused ? "paused"
        : `reading ${currentSentence + 1}/${sentences.length} · ${settings.speed.toFixed(2)}x`);
    }
    const speed = $("speed");
    if (speed && document.activeElement !== speed && !speed.matches(":active")) { const v=String(settings.speed); if (speed.value !== v) speed.value=v; }
    const speedVal = $("speedVal");
    if (speedVal) scSetText(speedVal, `${settings.speed.toFixed(2)}x`);
    const showFollow = !!playing && !!settings.autoScroll && !followScroll;
    for (const id of ["follow", "miniFollow"]) { const b = $(id); if (b) b.hidden = !showFollow; }
    renderEngineStatus();
  }

  const PANEL_CSS = `
    :host { all: initial; }
    [hidden] { display:none !important; }
    .panel { font-family: system-ui, sans-serif; width: 260px; background:#1e1e22; color:#f4f4f5;
      border:1px solid #3a3a42; border-radius:12px; box-shadow:0 8px 30px rgba(0,0,0,.4); overflow:hidden; position:relative; }
    .panel.collapsed .body { display:none; }
    .panel.collapsed { width:auto; }
    .panel.collapsed .header { padding:5px 7px; gap:5px; }
    .panel.collapsed .header .title { display:none; }
    .panel:not(.collapsed) .mini-play { display:none; }
    .panel:not(.collapsed) .follow-icon { display:none; }
    .mini-play { background:#2f6fed; width:30px; height:30px; font-size:13px; }
    .mini-play:hover { background:#3b7bff; }
    /* minimized pill: no text; the border fills with engine progress */
    .panel.collapsed.busy::before {
      content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
      padding:2px;
      background: conic-gradient(#3b82f6 calc(var(--sc-progress, 0) * 1%), transparent 0);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      mask-composite: exclude;
    }
    .panel.collapsed.busy.indeterminate::before { background: #3b82f6; animation: sc-ring-pulse 1.2s ease-in-out infinite; }
    @keyframes sc-ring-pulse { 0%, 100% { opacity: .2; } 50% { opacity: .9; } }
    .engine-status { color:#93c5fd; height:14px; line-height:14px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .engine-status:empty { visibility:hidden; }
    .header { display:flex; align-items:center; gap:6px; padding:8px 10px; background:#2a2a31; cursor:move; user-select:none; }
    .header .title { font-weight:600; font-size:13px; }
    .spacer { flex:1; }
    .icon { background:#3a3a44; color:#fff; border:none; border-radius:6px; width:26px; height:26px; cursor:pointer; font-size:12px; line-height:1; }
    .icon:hover { background:#4a4a56; }
    .icon.on { background:#f1c40f; color:#1a1a1a; }
    .icon.big { width:34px; height:34px; font-size:14px; background:#2f6fed; }
    .body { padding:10px; display:flex; flex-direction:column; gap:8px; }
    .row { display:flex; align-items:center; gap:8px; font-size:12px; }
    .controls { justify-content:space-between; }
    .status { color:#a1a1aa; font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .row.status { min-height:14px; }
    .pipeline-list { color:#d4d4d8; font-size:10px; line-height:1.35; overflow-wrap:anywhere; }
    .mini-pipeline { display:grid; grid-template-columns:repeat(auto-fill,minmax(13px,1fr)); gap:2px; max-height:118px; overflow:auto; padding:5px; border:1px solid #3a3a42; border-radius:7px; background:#17171b; }
    .pipe { display:inline-flex; align-items:center; justify-content:center; min-width:13px; min-height:16px; border:1px solid #3a3a42; border-radius:3px; background:#24242a; color:#9ca3af; font:9px system-ui,sans-serif; padding:0; }
    .pipe.pending { color:#6b7280; }
    .pipe.queued { background:#292524; color:#fbbf24; border-color:#d97706; }
    .pipe.rendering { background:#172554; color:#93c5fd; border-color:#3b82f6; }
    .pipe.ready { background:#052e16; color:#86efac; border-color:#22c55e; }
    .pipe.playing { background:#2563eb; color:#fff; border-color:#60a5fa; }
    .pipe.current-paused { background:#422006; color:#fcd34d; border-color:#f59e0b; }
    .pipe.played { background:#052e16; color:#86efac; opacity:.75; }
    .pipe.failed { background:#450a0a; color:#fca5a5; border-color:#ef4444; }
    .pipe.pruned { opacity:.45; }
    .speed input { flex:1; }
    .follow-btn { background:#2f6fed; color:#fff; border:none; border-radius:6px; padding:5px 8px; font:600 12px system-ui,sans-serif; cursor:pointer; }
    .follow-btn:hover { background:#3b7bff; }
    .follow-icon { background:#f1c40f; color:#1a1a1a; }
    .follow-icon:hover { background:#f5d33c; }
    label { display:flex; align-items:center; gap:6px; }
    select { flex:1; max-width:150px; background:#2a2a31; color:#fff; border:1px solid #3a3a42; border-radius:6px; padding:3px; font-size:12px; }
  `;

  // ------------------------------------------------------------- commands
  async function handleCommand(name, extra = {}) {
    await loadSettings();
    resolveEngine();
    switch (name) {
      case "start-reading":
        ensurePanel(); renderPanel();
        prepareAndStart("page");           // read page; `start-reading-selection` reads selection
        break;
      case "start-reading-selection":
        ensurePanel(); renderPanel(); readSelection(); break;
      case "stop-reading": stopReading(true); break;
      case "toggle-reading":
        if (playing) stopReading(true); else { ensurePanel(); prepareAndStart("page"); } break;
      case "toggle-play": ensurePanel(); togglePlay(); break;
      case "rewind": rewind(); break;
      case "forward": forward(); break;
      case "prev-sentence": prevSentence(); break;
      case "next-sentence": nextSentence(); break;
      case "speed-up": setSpeed(settings.speed + (settings.speedStep || 0.05)); break;
      case "speed-down": setSpeed(settings.speed - (settings.speedStep || 0.05)); break;
      case "speed-set": setSpeed(Number(extra.speed)); break;
      case "toggle-highlight": settings.highlight = !settings.highlight; setStorage({ highlight: settings.highlight }); if (!settings.highlight) clearWordHighlights(); broadcast(); break;
      case "toggle-favorite-voice": await toggleFavoriteVoice(); break;
      case "next-favorite-voice": await cycleFavorite(+1); break;
      case "prev-favorite-voice": await cycleFavorite(-1); break;
      case "cycle-favorite": await cycleFavorite(+1); break;
      default: break;
    }
  }

  function removePanel() {
    panelVisible = false;
    if (panelHost) { try { panelHost.remove(); } catch {} }
    panelHost = null; panelRoot = null; lastMiniPipelineSignature = "";
  }
  function ensurePanel() { 
    buildPanel(); panelVisible=true;
    if (settings.showSidePlayer && panelHost) panelHost.style.display = "block"; 
    clampPanelIntoView();
  }

  function resolveEngine() {
    const p = settings.provider || "browser";
    engine = p === "selfhosted" ? "selfhosted"
      : p === "embedded" ? "embedded"
      : p === "supertonic" ? "supertonic"
      : "browser";
  }

  // ------------------------------------------------------------- messaging
  if (EXT) {
    EXT.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return false;
      if (msg.type === "sc-command") { handleCommand(msg.name, msg.extra || {}); sendResponse({ ok: true }); return true; }
      if (msg.type === "sc-get-state") { sendResponse({ ...state, reading: playing, paused, siteEnabled, speed: settings.speed, totalWords: words.length, totalSentences: sentences.length }); return true; }
      if (msg.type === "sc-panel-close") { stopReading(true); removePanel(); sendResponse({ ok: true }); return true; }
      if (msg.type === "sc-get-debug") { getDebugSnapshot().then((snapshot) => sendResponse(snapshot)).catch((e) => sendResponse({ ok: false, error: e?.message || String(e) })); return true; }
      if (msg.type === "sc-clear-debug") { debugEvents = []; lastSynthesisError = null; sendResponse({ ok: true }); return true; }
      if (msg.type === "sc-refresh-site") { loadSettings().then(() => broadcast()); sendResponse({ ok: true }); return true; }
      if (msg.type === "sc-engine-progress") { engineStatusText = String(msg.text || ""); renderEngineStatus(); sendResponse({ ok: true }); return true; }
      return false;
    });
    // live settings updates (from options/popup)
    EXT.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const invalidateRendering = ["voice","provider","model","supertonicModelBase","supertonicSteps","supertonicLang","embeddedBackend","embeddedThreads"].some((key) => changes[key]);
      loadSettings().then(() => {
        resolveEngine(); applyStyleVars();
        if (audio) audio.playbackRate = settings.speed; // apply live speed changes
        renderMiniPipeline(); broadcast();
        if (invalidateRendering) {
          clearSynthCache("render-inputs-changed");
          if (playing && currentSentence >= 0) jump(currentSentence);   // don't play/reuse audio rendered for another provider/voice/model/language/backend
        }
      });
    });
  }

  // ------------------------------------------------------------- init
  (async function init() {
    settingsReady = loadSettings();
    await settingsReady;
    resolveEngine();
    applyStyleVars();
    // Scroll anywhere while reading (window, an inner scroller, or a scrollbar
    // drag) feeds the stickiness check; capturing catches non-bubbling scrolls.
    document.addEventListener("scroll", (e) => {
      if (panelHost && e.target && (e.target === panelHost || panelHost.contains?.(e.target))) return;
      evaluateFollowScroll();
    }, { passive: true, capture: true });
    window.addEventListener("resize", () => evaluateFollowScroll(), { passive: true });
    // Do not create a hidden draggable panel on every tab. Only reading tabs
    // call ensurePanel(); remove stale panels from previous injection/reload.
    try { document.querySelectorAll(`.${NS}-player`).forEach((el) => el.remove()); } catch {}
    panelHost = null; panelRoot = null; panelVisible = false;
  })();

  async function getDebugSnapshot() {                 // Options > Debug + content-script console
    await loadSettings();
    const root = pickRoot();
    const raw = buildWordList(root);                 // NON-mutating scan
    const sel = window.getSelection ? window.getSelection().toString().trim() : "";
    const cur = currentSentence < 0 ? 0 : currentSentence;
    const totalSentences = sentences.length;
    const prefetchTarget = engine === "browser" ? 0 : prefetchAheadCount();
    const prefetchP = prefetchParallelism();
    const inStockTotal = synthCache.size;
    const inFlightTotal = inFlightPrefetch.size;
    let inStockAhead = 0;
    const aheadEnd = Math.min(totalSentences, cur + 1 + prefetchTarget);
    for (let i = cur + 1; i < aheadEnd; i++) if (synthCache.has(i)) inStockAhead++;
    const aheadTargetCount = Math.max(0, Math.min(prefetchTarget, Math.max(0, totalSentences - cur - 1)));
    // Recompute scheduler exactly as pumpPrefetch() would, read-only.
    let schedulerInStock = 0;
    for (let i = cur + 1; i < totalSentences; i++) if (synthCache.has(i)) schedulerInStock++;
    const schedulerWanted = Math.max(0, prefetchTarget - schedulerInStock);
    const schedulerCanStart = Math.max(0, prefetchP - inFlightTotal);
    const schedulerToRequest = Math.max(0, Math.min(schedulerWanted, schedulerCanStart));
    let scan = cur + 1; const nextToRequest = [];
    let toRequest = schedulerToRequest;
    while (toRequest > 0 && scan < totalSentences) {
      while (scan < totalSentences && synthCache.has(scan)) scan++;
      if (scan >= totalSentences) break;
      nextToRequest.push(scan); scan++; toRequest--;
    }
    const renderingAhead = []; const readyAhead = []; const pendingAhead = []; const failedAhead = [];
    const aheadAll = [];
    for (let i = cur + 1; i < totalSentences && aheadAll.length < prefetchTarget; i++) {
      aheadAll.push(i);
      const m = sentenceMeta.get(i) || {};
      if (inFlightPrefetch.has(i) || m.status === "rendering") renderingAhead.push(i);
      else if (synthCache.has(i) && m.status !== "failed") readyAhead.push(i);
      else if (m.status === "failed") failedAhead.push(i);
      else pendingAhead.push(i);
    }
    const pipeline = [];
    for (let i = 0; i < totalSentences; i++) {
      const m = sentenceMeta.get(i) || {};
      const { status, metaStatus, inCache, inFlight } = pipelineStatus(i);
      pipeline.push({
        index: i, status, metaStatus, inCache, inFlight,
        current: i === currentSentence, retained: inCache, playedAt: m.playedAt || null,
        renderedAt: m.renderedAt || null, renderStartedAt: m.renderStartedAt || null, prunedAt: m.prunedAt || null,
        audioBytes: m.audioBytes || 0, marksCount: m.marksCount || 0, synthesisMs: m.synthesisMs ?? null,
        audioDuration: m.audioDuration ?? null, scheduleLength: m.scheduleLength || 0, scheduleSource: m.scheduleSource || null,
        source: m.source || null, cacheHit: m.cacheHit ?? null, error: m.error ? scrubDebugString(m.error) : null,
        preview: sentencePreview(sentences[i]?.text, 110),
      });
    }
    const statusCounts = {};
    for (const p of pipeline) statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
    const rendering = pipeline.filter((p) => p.status === "rendering").map((p) => p.index).sort((a,b)=>a-b);
    const queuedToRender = pipeline.filter((p) => p.status === "queued").map((p) => p.index).sort((a,b)=>a-b);
    const ready = pipeline.filter((p) => p.inCache && p.metaStatus !== "failed").map((p) => p.index).sort((a,b)=>a-b);
    const played = pipeline.filter((p) => p.playedAt || p.metaStatus === "played" || p.metaStatus === "pruned").map((p) => p.index).sort((a,b)=>a-b);
    const failed = pipeline.filter((p) => p.status === "failed" || p.metaStatus === "failed").map((p) => p.index);
    let embeddedSupertonic = null;
    if (engine === "supertonic" && EXT) {
      try { embeddedSupertonic = await EXT.runtime.sendMessage({ type: "sc-supertonic-debug", target: "background" }); }
      catch (e) { embeddedSupertonic = { ok: false, error: e?.message || String(e) }; }
    }
    let gpuAdapter = null;
    try { if (navigator.gpu) { const adapter = await navigator.gpu.requestAdapter(); if (adapter) gpuAdapter = { vendor: adapter.info?.vendor || "", architecture: adapter.info?.architecture || "", description: adapter.info?.description || "", isFallbackAdapter: adapter.info?.isFallbackAdapter ?? null }; } } catch {}
    return {
      ok: true,
      timestamp: new Date().toISOString(), version: EXT?.runtime?.getManifest?.().version || "",
      url: location.href, host: hostKey(), title: document.title, source: state.source,
      siteEnabled, reading: playing, paused, provider: settings.provider, engine, voice: settings.voice, effectiveVoice: effectiveVoice(),
      supertonicLang: settings.supertonicLang || "en", model: settings.model || "", speed: settings.speed,
      minSpeed: settings.minSpeed, maxSpeed: settings.maxSpeed, speedStep: settings.speedStep,
      autoSpeedUp: !!settings.autoSpeedUp, autoSpeedMax: settings.autoSpeedMax, autoScroll: !!settings.autoScroll,
      highlight: !!settings.highlight, highlightWord: !!settings.highlightWord, highlightSentence: !!settings.highlightSentence,
      clickToListen: !!settings.clickToListen, hoverToListen: !!settings.hoverToListen,
      showPlayButtons: !!settings.showPlayButtons, showSidePlayer: !!settings.showSidePlayer,
      currentSentence, currentWord, totalSentences, totalWords: words.length, sentences: totalSentences, words: words.length,
      currentSentencePreview: sentencePreview(sentences[currentSentence]?.text, 180),
      nextSentencePreview: sentencePreview(sentences[currentSentence + 1]?.text, 180),
      scheduleSentence, scheduleLength: schedule.length, scheduleFirst: schedule[0] || null, scheduleLast: schedule[schedule.length - 1] || null,
      scheduleSource: currentSentence >= 0 ? (sentenceMeta.get(currentSentence)?.scheduleSource || null) : null,
      consecutiveFailures, maxConsecutiveFailures, lastSynthesisError: scrubDebugString(lastSynthesisError),
      audio: audio ? { currentTime: audio.currentTime, duration: audio.duration, paused: audio.paused, ended: audio.ended, readyState: audio.readyState, networkState: audio.networkState, playbackRate: audio.playbackRate, volume: audio.volume, muted: audio.muted, errorCode: audio.error?.code ?? null, errorMessage: scrubDebugString(audio.error?.message || ""), srcKind: audio.src ? (audio.src.startsWith("blob:") ? "blob" : audio.src.slice(0, 30)) : "" } : null,
      prefetch: {
        enabled: engine !== "browser", prefetchCountX: Math.max(1, Math.floor(Number(settings.prefetchCount ?? settings.prefetchAhead ?? 1) || 1)),
        targetForward: prefetchTarget, inStockTotal, inStockAhead, inFlightTotal, renderingTotal: rendering.length, queuedTotal: queuedToRender.length,
        readyTotal: ready.length, playedTotal: played.length, failedTotal: failed.length, pendingTotal: pipeline.filter((p) => p.status === "pending").length,
        schedulerInStock, schedulerWanted, schedulerCanStart, schedulerToRequest, nextToRequest,
        prefetchParallelism: prefetchP, retainedBack: retainBackCount(), retainedBackActual: [...synthCache.keys()].filter((k) => k < cur).length,
        retainedForward: [...synthCache.keys()].filter((k) => k > cur).length, prefetchBackSetting: settings.prefetchBack ?? null,
        bufferFullAheadWindow: prefetchTarget > 0 && inStockAhead >= aheadTargetCount, schedulerBufferFull: prefetchTarget > 0 && schedulerInStock >= prefetchTarget,
        aheadTargetCount, ahead: aheadAll, renderingAhead, readyAhead, pendingAhead, failedAhead, queuedToRender,
        nextPhrases: pipeline.slice(cur + 1, cur + 1 + prefetchTarget).map((p) => ({ index: p.index, status: p.status, inCache: p.inCache, inFlight: p.inFlight, preview: p.preview })),
        currentlyRendering: rendering.map((i) => ({ index: i, preview: pipeline[i]?.preview || "" })),
        cacheKeys: [...synthCache.keys()].sort((a, b) => a - b), inFlightKeys: [...inFlightPrefetch.keys()].sort((a, b) => a - b),
      },
      statusCounts, pipeline, events: debugEvents.slice(-150),
      diagnostics: {
        extensionId: EXT?.runtime?.id || "", userAgent: navigator.userAgent, language: navigator.language,
        online: navigator.onLine, hardwareConcurrency: navigator.hardwareConcurrency || null,
        crossOriginIsolated: !!globalThis.crossOriginIsolated, isSecureContext: !!globalThis.isSecureContext,
        sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined", navigatorGpu: !!navigator.gpu, gpuAdapter,
        cacheStorage: typeof caches !== "undefined", speechSynthesis: typeof window.speechSynthesis !== "undefined",
        browserVoices: (() => { try { return window.speechSynthesis.getVoices().length; } catch { return 0; } })(),
        readingStartedAt, rootTag: root.tagName, rootClass: (root.className || "").toString().slice(0, 60),
        rootTextChars: ((root.innerText || root.textContent || "").trim().length), collectableWords: raw.raw.length,
        selectionChars: sel.length, scWordInjected: document.querySelectorAll(".sc-word").length,
        scPlayBtnInjected: document.querySelectorAll(".sc-play-btn").length, scPlayerInjected: document.querySelectorAll(".sc-player").length,
        scActiveWord: document.querySelectorAll(".sc-active-word").length, scInSentence: document.querySelectorAll(".sc-in-sentence").length,
        isGmail: location.hostname === "mail.google.com", a3sCount: document.querySelectorAll(".a3s").length, iframeCount: document.querySelectorAll("iframe").length,
      },
      embeddedSupertonic,
      // Legacy concise diagnostic fields (Gmail etc.)
      rootTextChars: ((root.innerText || root.textContent || "").trim().length), collectableWords: raw.raw.length,
      scWordInjected: document.querySelectorAll(".sc-word").length, scPlayBtnInjected: document.querySelectorAll(".sc-play-btn").length,
      scPlayerInjected: document.querySelectorAll(".sc-player").length, scActiveWord: document.querySelectorAll(".sc-active-word").length,
      scInSentence: document.querySelectorAll(".sc-in-sentence").length, selectionChars: sel.length, isGmail: location.hostname === "mail.google.com",
      a3sCount: document.querySelectorAll(".a3s").length, iframeCount: document.querySelectorAll("iframe").length,
      settingsSafe: {
        provider: settings.provider, engine, voice: settings.voice, model: settings.model || "", supertonicLang: settings.supertonicLang || "en",
        speed: settings.speed, prefetchCount: settings.prefetchCount, prefetchParallelism: settings.prefetchParallelism, prefetchBack: settings.prefetchBack ?? null,
        maxConsecutiveFailures, embeddedBackend: settings.embeddedBackend || "auto", embeddedThreads: settings.embeddedThreads ?? null,
        serverUrl: settings.serverUrl ? (() => { try { const u = new URL(settings.serverUrl); return `${u.protocol}//${u.host}`; } catch { return "(set)"; } })() : "",
        apiKeyConfigured: !!settings.apiKey, // never expose secret
      },
    };
  }

  // expose for debugging / testing
  window.SpeechClone = {
    start: (src) => { ensurePanel(); prepareAndStart(src || "page"); },
    readSelection, stop: () => stopReading(true), togglePlay,
    setSpeed, state: () => ({ ...state, reading: playing, paused, sentences: sentences.length, words: words.length, engine }),
    debug: getDebugSnapshot,
    clearDebug: () => { debugEvents = []; lastSynthesisError = null; return { ok: true }; },
  };
})();
