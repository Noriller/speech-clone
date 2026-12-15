# Gmail support

SpeechClone reads received Gmail messages in the normal Gmail web UI.

## Quick checklist

1. **Site enabled.** Popup → *Enable on this site* + *Enable globally*, or
   Options → `enabled` / `siteDefault`, or the *Toggle on this site* shortcut.
2. **Extension injected.** Check `chrome://extensions` for errors, then reload
   Gmail (content scripts are not injected into pages that were already open).
3. **Open a message, not the inbox.** The message body is `.a3s`; the inbox
   list has no opened body. `pickRoot()` prefers the largest visible `.a3s`,
   then `[role=main]`, `article`, `main`, and finally `body`.
4. **No accidental selection.** `start-reading` reads the page;
   `start-reading-selection` reads the current selection.
5. **Settings that matter:** `showSidePlayer`, `showPlayButtons`, `highlight`,
   `highlightWord`, `highlightSentence`, `autoScroll`, provider + voice.
6. **Rendering.** Word spans are `.sc-word`; the current word is
   `.sc-active-word`, the current sentence `.sc-in-sentence`; block play
   buttons are `.sc-play-btn`; the player is `.sc-player`. Styles are
   namespaced and use `!important` where needed.
7. **What is readable.** `collectTextNodes` skips
   `script/style/noscript/svg/button/input/select/option`, `audio/video`,
   `[aria-hidden=true]`, `contenteditable`, hidden nodes and common noise.
   Gmail's compose box is `contenteditable`, so it is skipped by design: read
   received mail, or select compose text and use *Read selection*.
8. **Frames.** The manifest runs the content script in the top frame only
   (`all_frames: false`). If Gmail renders the body in an iframe you may get
   reading without highlight or play buttons; check
   `window.SpeechClone.debug()` → `iframeCount` / `a3sCount`.
9. **Trigger.** `Alt+Shift+S`, the popup's *Read page*, or a block play button.

## `window.SpeechClone.debug()`

The content script runs in an isolated world, so evaluate it in DevTools with
the context set to **SpeechClone** (the page console cannot see it):

```js
await window.SpeechClone.debug()
```

It returns `siteEnabled`, `reading`, `provider`, `engine`, `showPlayButtons`,
`showSidePlayer`, `highlight*`, `selectionChars`, `rootTag`, `rootClass`,
`rootTextChars`, `collectableWords`, `scWordInjected`, `scPlayBtnInjected`,
`scPlayerInjected`, `scActiveWord`, `scInSentence`, `source`, `a3sCount`,
`iframeCount`, `isGmail`.

## Pages that change while reading (modal open)

Gmail re-renders message bodies while you read: opening another message,
"show trimmed content", lazy images. SpeechClone handles that:

- **Stop/close unwraps in place.** Word spans are replaced by their text
  instead of restoring an `innerHTML` snapshot, so Gmail's own changes are
  never reverted and its nodes/handlers stay alive. Word click/hover listeners
  use an `AbortController` and are removed on stop, so repeated reads don't
  stack duplicate handlers.
- **Rescan.** While reading, a `MutationObserver` watches the page. If the
  reading root is removed, becomes hidden (Gmail keeps old message bodies in
  the DOM) or loses most of its word spans, reading is rebuilt from the new DOM
  and continues at the same sentence text (or from the top when the content is
  completely different). It gives up cleanly after 5 rescans in 10 seconds.
- **Disposal.** Audio source, blob URL, speechSynthesis utterance, animation
  frame, prefetch cache and the observer are released on stop. The player panel
  stays open until you close it (that is deliberate).

## Verified vs. not

- **Verified:** Gmail-shaped DOM (`[role=main]`, `.nH`, `.gs`, `.ii.gt`,
  `.a3s.aiL`, tables) reads with word/sentence highlight, play buttons and
  player on Chromium.
- **Not verified:** a logged-in `mail.google.com` session. If reading is
  broken there, capture `window.SpeechClone.debug()` first; then consider
  `all_frames=true` + frame-targeted routing, a `.a3s` reading-order fallback,
  or shadow-DOM overlay highlighting for Gmail's aggressive CSS.
