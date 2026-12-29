# Frontend notes (full)

The long form of the rules in `frontend/AGENTS.md`. Read the section for the code you are changing.

## Conventions
- Functional components with hooks, no class components
- State management: useState/useCallback in App.jsx, passed as props
- No state library (Redux etc.) — props and callbacks only
- CSS: single App.css + index.css, no CSS modules, no styled-components
- Theme: Catppuccin Mocha (bg #1e1e2e, sidebar #181825, accent #89b4fa, text #cdd6f4)
- Mobile: responsive at 768px breakpoint, sidebar becomes slide-over overlay
- URL state: hash-based routing (#namespace/path/to/note.md)
- API calls: all go through api.js which handles JWT and 401 redirects
- marked v15: use plain renderer object (NOT `new marked.Renderer()`), method signature is `({ text, lang })` for code blocks. **Register the renderer via `new Marked().use({renderer: {...}})`, NOT via the per-call `marked(src, {renderer})` option** — the per-call form replaces the default renderer entirely (no fallback), so any token type you don't override crashes with `this.renderer.X is not a function`. Also: never call `this.parser.parseInline(token.tokens)` from a custom `listitem`; task items with nested blocks will blow up with `Token with "list" type was not found`. Rely on marked's built-in GFM task rendering and re-wire the checkboxes in the DOM post-pass.
- Mermaid: rendered post-DOM-insert by querying `.mermaid-source` divs
- Two editor modes: Basic (textarea, Editor.jsx) and Live (Crepe, LiveEditorCrepe.jsx)
- Live editor: lazy-loaded via React.lazy(), only downloads when user switches to Live mode. The chunk is ~1.1 MB (~340 KB gzipped) — Crepe + Vue runtime + CodeMirror + KaTeX.
- Crepe (v3.10.0+): `@milkdown/crepe` is the same editor Milkdown's playground uses. Provides block-edit (drag handle + slash menu), native task-list checkboxes, KaTeX math, polished tables, image-block upload UI, link tooltip. Built on `@milkdown/kit/preset/{commonmark,gfm}` under the hood — same schema as pre-v3.10's hand-rolled Milkdown stack.
- Custom plugins (in `live-editor-plugins.jsx`): `commentHighlightPlugin` (yellow highlight on commented text, anchor disambiguation via `rangeStart`), `clearEmptyBlockPlugin` (backspace empty heading → paragraph), `tableCellCheckboxPlugin` (literal `[ ]`/`[x]` in cells render as interactive checkboxes via decorations; markdown bytes unchanged on serialize), `wikilinkDecorationPlugin` (v3.11.5+ — `[[wikilink]]` spans get a link-coloured highlight + `data-wikilink`; decoration-only so bytes stay literal `[[...]]`, Ctrl/Cmd+Click navigation wired in `LiveEditorCrepe.jsx`), `LiveToolbar` (Undo / Redo / format / insert / table commands).
- **A queued autosave is flushed on navigation, never cancelled** (v4.2.1+). `openNote` / `openNoteDirect` / `handleSelectNs` used to `clearTimeout` the previous file's pending save, which silently discarded every edit made inside the debounce window. They now `await flushPendingSave()`, and the order is load-bearing: it must run **before** `getNote()`, because `etagRef` is shared, so a save that ran afterwards would send the *new* file's etag with the *old* file's content. An editor that debounces internally registers its pending state through `registerFlush` so it can be drained at the same point — the drawing canvas does this. Do **not** flush from an unmount cleanup: by then the app has moved on and the content would be applied to the next note.
- **`<Suspense>` is not error handling** (v4.2.1+). It covers a *pending* dynamic import; a *rejected* one throws to React's root and unmounts the whole app — blank page, no sidebar, no way out. Every `React.lazy()` surface must sit inside `ChunkErrorBoundary` (or `EditorErrorBoundary`, which flips Live to Basic), and its factory must go through `loadWithRetry`. `/assets/` also 404s on a miss rather than falling back to `index.html`, so a stale tab gets a clean failure instead of HTML parsed as a module.
- **A flex item that must scroll needs `min-width: 0`** (v4.2.1+). The task board's columns were unreachable with no scrollbar: `.tb-panel` is a flex item of `.split-view` (a flex row with `overflow: hidden`) and defaulted to `min-width: auto`, so it refused to shrink below the intrinsic width of N fixed columns, grew past the viewport, and was clipped. `overflow-x: auto` on the inner element can never fire while its parent is sized by its own content.
- **A command the UI tells you to RUN must be pasteable** (v4.3.3+). `<your-token>` is a shell **redirection**, so `mdnest login https://x <your-token>` fails with `no such file or directory: your-token` the moment it is pasted — and every `CodeBlock` in Settings has a Copy button that reproduces the text verbatim, so the instruction meant to unblock someone is the next thing that breaks. Use literal stand-ins (`mdnest_yourtoken`, `notes`, `@myserver`). Bracket notation stays fine in prose, in `Usage:` synopses, and in JSON config blocks, which are pasted into a *file*. This is the same rule the CLI adopted in v4.1.3; the lesson worth keeping is that the convention was written down and tested for **CLI output only**, so the surface that needed it most sat outside the test's reach for two years. `__tests__/pasteable-commands.test.js` closes it — and was itself verified against the pre-fix file, both that it flags all nine and that it does not flag the JSON block.
- **Colour goes through a token, never a literal** (v4.3.0+, `theme.css`). App.css / index.css / TaskBoard.css contain no hex; a literal is a colour that silently will not switch theme, and it fails invisibly for whoever is not on the theme the author was using. The layering is load-bearing rather than tidy: a *semantic* token (`--border`, `--surface-2`) may point at a different primitive per theme, which is the only reason light mode works. In Mocha a border and a raised panel can share a value because both read as "lighter than the page"; in Latte a border must be *darker* than what it encloses. `#313244` was a background 78 times and a border 102 times, so mapping by value would have flattened every light-mode border. The sharper case: `#1e1e2e` was also a *text* colour 33 times (a label on a filled accent button) — by value the page background, by role `--text-inverse`, which stays light when the page turns light. `__tests__/theme-tokens.test.js` pins that no literal creeps back, that every bare `var()` resolves, and that nothing reaches past the semantic layer to a `--ctp-*` primitive. Adding a colour means adding the semantic token to BOTH blocks in `theme.css`.
- **A new light-mode colour must be measured, not chosen** (v4.3.0+). `__tests__/theme-contrast.test.js` resolves every var() chain and asserts WCAG AA. Catppuccin Latte is a good palette that tunes its accents to sit on white *as accents* — icons, fills, large type — while mdnest uses them as body text, so stock Latte yellow measures 2.31:1 and green 2.96:1 against a 4.5:1 floor. Five hues are deliberately darker than upstream for that reason; don't "fix" them back. Dark mode's `--text-muted` is under AA and always has been (3.36:1) — that is pinned at its current level rather than asserted at AA, so it cannot silently get worse, and raising it is a deliberate design decision about 71 call sites, not a side effect.
- **A surface that draws imperatively will not re-theme on its own** (v4.3.0+). mermaid SVG and the Excalidraw canvas are written into the DOM outside React's control, so a theme change redraws nothing unless the theme is in the effect's dependency array — that is what `useTheme()` is for. mermaid additionally needs `applyMermaidTheme()` called at the top of the render effect, because its config is global and applies at *render* time; relying on a subscription elsewhere having fired first makes correctness depend on observer registration order.
- **Sanitization (v3.11.7+, `sanitize.js`): every path that puts rendered markup into the DOM goes through it.** `innerHTML` / `dangerouslySetInnerHTML` with `marked()` output, GitHub release notes, or mermaid SVG must call `sanitizeHtml` / `sanitizeSvg` — note bodies are user-authored and shared between users, and marked passes raw HTML through by design. If you add a new render target, route it through the same module rather than sanitizing inline. Two traps, both load-bearing: `sanitizeSvg` needs `ADD_TAGS: ['foreignObject']` because mermaid puts flowchart labels inside one and DOMPurify's svg profile excludes it (without it, diagrams render as blank shapes — nothing throws); and do **not** additionally allow `div`/`span`, because once allowed they fail DOMPurify's namespace check instead of being unwrapped and the labels vanish again. `sanitizeHtml` deliberately keeps `class`, `data-*`, and task checkboxes — the Preview's post-passes depend on them.
- Wikilinks (v3.11.5+, `wikilink.js`): resolution runs against the current namespace tree only (built via `buildPathIndex(tree)` and memoized in `App.jsx`, shared by `Preview.jsx` and the Live editor). Round-trip fidelity is the hard requirement — the Live editor stores literal `[[...]]`, but Milkdown's serializer escapes `[[`→`\[\[` in plain text, so `markdownUpdated` routes every serialized doc through `restoreWikilinks()` before `onChange`. Don't add a wikilink node to the schema — the decoration + serializer-unescape approach is deliberate so bytes never change.
- **A label's background is the shape that PAINTS it, not the first shape you find** (v4.3.1+, `mermaid-config.js`). `fixMermaidTextColors` picks each label's ink from the brightness behind it, and it got that wrong twice, in ways worth remembering because neither throws. (1) Mermaid nests an empty `<rect></rect>` spacer inside every flowchart node's `g.label`; it paints nothing but inherits the themed `mainBkg`, so the walk read `#313244` for a `#cfe4ff` node and inked it light-on-light. Candidates are now measured with `getBBox()` and zero-area shapes are skipped. (2) An **edge** label has no shape at all — mermaid paints it with a CSS `background-color` on the HTML inside the `foreignObject` — so an HTML label's own background now wins over any shape behind it. Brightness is composited over the diagram ground (`PALETTES[theme].background`) because that chip is half-transparent; the previous canvas parse returned `NaN` for any `rgba()` and only reached the right ink by accident. An unresolvable fill falls back to the theme's ordinary ink, never the light one — white on a pale canvas is the same invisibility.
- **`--text-inverse` is the ink for the ACCENT, not for anything coloured** (v4.3.1+). It resolves to `#1e1e2e` in dark and `#ffffff` in light, which is right on a filled accent button and wrong on anything that is bright in *both* themes. `--highlight` (the comment/search yellow) is exactly that, and inking it with `--text-inverse` put white on yellow at 1.32:1 in light mode. Marker text uses `--highlight-ink`. The palette assertions alone cannot catch a relapse — no ratio is wrong until you know which token the rule reached for — so `theme-contrast.test.js` also reads App.css and requires every rule filled with `--highlight` to set `--highlight-ink`.
- **The file toolbar wraps; it must never overflow** (v4.3.1+). It is one flex row whose groups are all `flex-shrink: 0`, so the only elastic item is `.toolbar-path` in the middle. When it was `flex: 1` with no `overflow` it grew to fill the row and then spilled its own children — the filename over the comment button, Rename over the settings icon — on any narrow editor (a 13" laptop, or any window with the comment panel open). It is `flex: 0 1 auto` with `margin-right: auto` now, the filename ellipsizes, and `.toolbar` sets `flex-wrap: wrap`. `tests/browser/toolbar-fit.spec.js` pins it at 1440 and 1024. Two things that test has to do and a naive one would not: skip nested pairs (Rename and Delete are *inside* `.toolbar-path`, and a parent enclosing its children is not a collision), and hit-test the intersection rather than trusting rectangles, because a control clipped by an `overflow: hidden` ancestor still reports its full box while painting nothing.
- Mermaid: `LiveEditorCrepe.jsx` defines an inline `mermaidNodeView` that renders the `MermaidBlock` React component for `code_block` nodes where `language === 'mermaid'`. The compose-mermaid plugin runs after `SchemaReady`, reads Crepe's existing `code_block` factory from `nodeViewCtx`, and writes a wrapper that delegates to it for non-mermaid blocks — so Crepe's CodeMirror UI still works for other code languages AND mermaid renders via our React component.
- Image upload: Crepe's `image-block` `onUpload` calls `uploadImage()` in `api.js`. `proxyDomURL` resolves the bare-filename markdown src (e.g. `![](photo.png)`) into `/api/files/<ns>/<dir>/<file>?token=<jwt>` for rendering — the `?token=` query param is the auth-fallback the middleware accepts for `<img>` GETs that can't carry an `Authorization` header.
- **The tree must refresh for writes that never touched the API** (v4.1.3+, `tree-refresh.js`). `tree-changed` is broadcast from the mutating-HTTP wrapper in `main.go`, so it fires *only* for changes that came through the API — git-sync pulling another machine's commits, a host-side editor, or a restored backup produce nothing. Do not gate the poll on `appConfig.liveCollab`: a connected websocket is not evidence the tree is current, and that gate meant installs running both collab and git-sync got no automatic update at all. Automatic refreshes pass `{ soft: true }` so they skip `treeLoading` — the sidebar draws an indicator bar whenever that's set, which is right for a user-initiated Refresh and pure noise on a timer.
- **The tree's drop target and create target are whatever the gesture implies** (v4.2.1+). Three rules that were each wrong once: an expanded folder's *contents area* is a drop target for that folder (otherwise a drop there bubbles to `.sidebar-tree`, which means "move to the namespace root" — so aiming inside a folder moved the file out of it); a **file** row must bail out of its drop handler *before* `preventDefault`/`stopPropagation`, so the event keeps bubbling to the containing folder instead of being swallowed; and the namespace root is a real row (`.tree-root-row`), because selecting a folder aims `+ Note`/`+ Drawing`/`+ Folder` at it and there would otherwise be no way back to the top level and no visible root drop target. The create destination is shown in each button's tooltip — it is invisible otherwise, which is what made "+ Note" landing somewhere unexpected feel arbitrary.
- Per-namespace last-file memory: `localStorage` key `mdnest_last_path:<ns>` records the path of whichever note was last opened in each namespace. Restored on namespace switch and on initial load when there's no URL hash. URL hashes still win for explicit navigation. Per-file scroll position lives in `mdnest_file_prefs:<ns>/<path>.scrollPct` (existing pre-v3.10 mechanism).
- Crepe nodeView composition: when overriding a node view that Crepe registers (e.g. `code_block` for mermaid, `table` for the click-to-cursor fix), the pattern is to wait for `SchemaReady`, read the existing entry from `nodeViewCtx`, then append a new entry with the same node-type id. `Object.fromEntries(nodeViewCtx)` keeps the last entry for duplicate keys, so ours wins; we keep a reference to the original factory and delegate to it for cases we don't want to override.
- Both editor implementations share the same onChange/content props — Crepe is now the only Live editor, but `App.jsx` keeps its lazy import named `LiveEditor` so the JSX call site stays editor-agnostic.

## Back, Forward and reload

The person's place is the address (`hashRoute.js`) plus what is in front of it
without an address: a Notes First chat, the full Pages view, and on a phone
Settings, Features and Agent Den. Those are kept in `history.state`, so links do
not change. `place.js` decides what a change does to the history. One effect in
`App.jsx` ("Keep the address in step with the screen") applies it, and
`followAddress` handles Back, Forward and pasted links.

**A new way to go somewhere calls `move()`** next to its state changes. Then:

| The change | History |
|---|---|
| The person opened a note, chat, board, workspace, Pages, the Admin Panel, or a screen that fills a phone (`move()`) | push: one Back step |
| The person closed it, and the entry before shows just that | step back, so the closed thing does not come back on the next Back |
| The app corrected itself: a restore after loading, a rename, a note that is gone, a feature switched off (no `move()`) | replace |
| Typing, scrolling, editor mode, theme, filters, side panel tabs, Admin Panel tabs, beside or full size | not a place, or replace |

- **Never call `history.pushState` or `replaceState` for a move yourself**, and
  do not call `setHash` next to a move: it overwrites the entry being left.
  `setHash` is only for corrections.
- **Back loads first and shows after.** The note (or chat) of the entry is
  fetched before anything on screen changes. If the server says it is gone or
  not allowed, Back looks one entry further, without an error. If the server
  cannot be reached, the screen, its text and the step all stay. Leaving a
  note goes through `flushPendingSave()` as everywhere else.
- **An open dialog comes first.** Back closes the top dialog and stays. A dialog
  that holds typed text (`keep` in `useEscapeToClose`) stays open. A dialog that
  handles Escape itself registers with `useOpenDialog`. A side panel passes
  `panel: true` and is left alone.
- **Escape works the same way in every side panel** (Chats, Pages, Stickies,
  Outline, Comments): it closes the panel wherever the focus is, with two
  exceptions. An open menu or dialog closes first and the panel stays. While
  you type in the note, or in another field outside the panel, Escape belongs
  there. The rule is `escapeIsElsewhere` (`DialogClose.jsx`); a new side panel
  passes it as `keep` to `useEscapeToClose`, with `panel: true`.
- **A phone does not reopen a side panel** remembered from a wide screen, and
  does not change what the wide screen remembers (`dockedPanel` in `App.jsx`).
- **The Admin Panel has an address** (`#!admin/<tab>`). It is honored only for
  an admin of a team install, after `/api/me` has answered (`mayAdmin`).
- **A history step cancels a reload that has not started.** When the sign-in ends
  during a Back, `signInEnded` (`api.js`) therefore reloads again on `popstate`.
- The address is not compared with the screen until the first screen is complete
  (`settled`), or a reload would drop the chat it is about to restore. The
  person can already use the page by then, so a move they make in that time is
  a step too.

`tests/browser/back-button.spec.js` and `admin-panel.spec.js` walk all of this.

## The line that says what agents are doing

`ChatPresence` (`ChatView.jsx`) is the one line above the message box, in Notes
First and in the classic layout. It says only what the server knows: "says"
for an agent's own `/status`, "has new messages" for messages that were handed
over, "waiting" for a live poll. Do not write "working" or "thinking", and do
not add moving dots, for a state that is only inferred: an agent that was
killed looks the same as one that is busy.

## Where a chat sits in Notes First

These rules decide the chat layout in Notes First. A change to this layout is
checked against them and walked by hand in a browser at a wide and a narrow
width; `tests/browser/chat-layout.spec.js` walks every move below. The classic
layout (Notes First off) does not use any of this.

1. Where a chat sits, beside the main area or full size, is one choice, kept
   in this browser (`mdnest_chat_layout`, see `chatLayout.js`). The layout you
   last had is the layout you get next. It changes only when you change the
   layout yourself: the "Beside note" and "Expand chat" button, Files while a
   chat is full size, or opening a note from a link in the chat. Switching
   workspace, picking another chat, closing the chat, a reload or a new tab
   does not reset it.
2. Chats (the sidebar tab, and on a phone the Chats button in the bar, which
   does the same) never covers the main area. It shows the chat list on the
   left and leaves the note, the task board or Pages where they are.
3. A chat picked from the list opens where the choice says. Discussing a
   passage is one exception: the chat sits beside the passage for that
   once, and the choice is not changed. Opening the address of a note (a
   pasted link) while a chat is full size is the other: the note shows
   beside the chat for that once, or instead of it where one pane fits, with
   "Back to chat" in the bar. Back and Forward to another note under the same
   chat also show it beside. A place without a chat closes the chat.
4. Each workspace comes back the way you left it. If a chat was open there
   when you left, its last chat opens again in the same place when you come
   back, whatever you looked at in between; if no chat was open, none opens.
   A workspace you never left before follows the one you are leaving: with a
   chat open, its last chat opens. The last chat and whether a chat was open
   are kept per signed-in account (`mdnest_last_chat:` and
   `mdnest_chat_open:` plus the account and the workspace). A last chat that
   was deleted, or that this account can no longer read, opens nothing and
   shows no error, and the next chat picked opens where the choice says. A
   chat is never offered to another account on the same browser.
5. With nothing in the main area, a chat shows full size, because there is
   nothing to sit beside. Opening a note puts it beside again when that is the
   choice. Chats with nothing in the main area shows one line and the "New
   chat" button, never a second list of chats.
6. A phone or a narrow window (`onePane`) shows one pane. The choice is kept
   and applies again when the window is wide.
7. Outline shares the right side with the chat, because it is used while
   reading. When it closes, or Chats is clicked, the chat comes back where it
   was. Closing the full stickies board also brings the chat back.
8. Work, Stickies and the Pages list never take the chat's place. Each is a
   popup over it (`Popup.jsx`), at every width, and closing it leaves the
   scroll position and the draft as they were. The classic layout keeps
   Stickies and Pages in the side panel (`StickiesPanel.jsx` draws both). A note opened from Work closes the popup once the note is there;
   a note that cannot be opened leaves it open with the reason.

## The top bar in Notes First

The sidebar header, the bar above the note (`NoteBar.jsx`), the chat header and
the side panel's header read as one bar. `tests/browser/top-bar.spec.js` checks
the rules below. The classic layout keeps its own toolbar (`ClassicToolbar` in
`Toolbar.jsx`).

- **One height, one row.** Every header is `--bar-height` tall at every width,
  never wraps, and has one line under it. Controls are `--bar-control` tall, or
  40px on a phone. Something that explains the chat (the private chat line) goes
  under the header, not in it.
- **The name has room first.** `useBarFit` tries three steps, widest first:
  words and icons, icons only, then the mode switch as a drop-down. It stops at
  the first step where the last folder and the file name fit whole. It measures
  because names differ in length, so a fixed width cannot decide. It runs when
  the bar's width or its contents change, never on typing: add anything that
  changes the bar's width to its `contents` string.
- **Nothing twice.** A control is in the bar or in the ⋯ menu, not both, and
  Chats is only the sidebar tab, except on a phone, where the sidebar is hidden.
  What is used less goes in the menu. Preview's own actions reach it through
  `actionsRef`.
- **Every control has a `title`.** Chats is two speech bubbles (`ChatsIcon.jsx`)
  and Comments is lines of text with a remark, so the two never look alike.
- **A menu group with no entries is not drawn**, so a feature that is off leaves
  no line behind.
- `BOARD_IN_BAR` in `NoteBar.jsx` moves the task board from the menu to an icon
  in the bar.

## Live editing, shared editing and outside changes

Read all of this before touching `App.jsx` save paths, `LiveEditorCrepe.jsx`, `sharedDoc.js`, `sharedText.js`, `collab.js` or the note poll.

- **An outside change to an open, non-shared note is merged, never a banner** (v4.8.13). With live collaboration off nothing pushes a CLI or agent change, so App checks the open note every `NOTE_POLL_MS` (5 s) with `If-None-Match`. An idle tab takes the new text; a tab with unsaved typing keeps its OLD etag, so its autosave is refused (409) and `mergeAndSave` three-way merges (`sharedText.mergeThreeWay`, lazy-imported to keep diff-match-patch out of the entry) and saves again. The Live editor merges through `registerOutsideMerge`, against its own document at that moment: `markdownUpdated` reaches App late, and merging App's copy dropped keystrokes. Worse, Milkdown's listener serializes the document of the last USER transaction (it skips `addToHistory: false`, which our outside merges use), so a report 200 ms after a keystroke could carry the text from before a merge that landed meanwhile; the handler therefore ignores the listener's markdown and serializes `crepe.getMarkdown()` (`live-outside-merge-debounce.spec.js` holds the note poll to land a merge inside that window); and it inserts only the changed blocks, because re-serializing the paragraph being typed in drops a trailing space and swept the caret to the end. The Basic textarea keeps its caret with `caret.mapCaret`. `cli-default-install.spec.js` pins all of it in `tests/e2e-browser.sh` (single mode, where live collaboration is always off: the backend enables it only in multi mode, so that harness's `ENABLE_LIVE_COLLAB=true` does nothing). `shared-unavailable.spec.js` breaks the websocket with `page.routeWebSocket` and runs in `tests/e2e-collab-multi.sh`.
- **The Live editor reads `readOnly` when Crepe has loaded, not when it was created** (T-104). Crepe loads after the first render, and an effect that runs before that finds no editor to change. A note opened after a deleted one was created read-only and stayed that way, with no label. `sharedDisabled` holds the `ns/path` it is about, never a bare flag, so it cannot reach the next note (`note-gone.spec.js`).
- **Text that is not in its file is held in `unsaved.js`, per note** (T-103). Every edit on the normal path is recorded with the version it was made on, and forgotten when the server has it. That list, not the queued timer, is what decides whether something is unsaved. A failed save is tried again only when the failure can pass (no answer, 408, 429, 5xx), 2 s later and then up to every 30 s, and at once on the browser's `online` event. A refused save (403, 404) is never sent again: the note is `stuck` and the app offers its text. PUT does not create a missing note, so a retry cannot bring a deleted one back. A 409 goes through the same three-way merge as the open note. Every way of loading a note goes through `loadNote`, which puts unsaved text back into what the server sent; a new loader that calls `getNote` directly loses it. `savedContentRef` and `etagRef` describe the OPEN note, so `doSave` checks that first and leaves a note that was left to the list. A shared note's session reports the same thing itself (`unsavedWork`, the `unsaved` event); on leaving, App takes that text in a layout cleanup, because the editor is gone by the time ordinary cleanups run. Code that learns the person lost access calls `unsaved.refuse(ns, path)`, and nothing more is sent for that note (`save-safety.spec.js`).
- **A rename by someone else keeps the editor mounted** (T-107). `note-moved` arrives before the old room closes; `followMoveRef` in App lets the shared session go (`release()`, the same handover as a lost connection), moves the unsaved text to the new path (`unsaved.move`), and only then changes `currentPath`. `editorKey` stays the same, so the caret and undo stay; anything in an editor that uses the path must read it live (`placeRef`), never from the closure it was created in. The tab that asked for the move ignores the message (`movedHere` in `api.js`). The server names the new place only to a person who may open it (`collab.Hub.NoteMoved`); never send the path in a broadcast instead (`note-renamed.spec.js`).
- **A refused sign-in ends the page through `api.signInEnded()`, once** (T-105). Never clear the token and reload yourself: App's hook (`onSignInEnd`) first puts the unsaved list in `sessionStorage` (`signInEnd.js`, what and how long is in `docs/security.md`), and when the browser refuses to store it the page stays open with a Copy text button instead of reloading. The account is read once per page load, because another tab can change the token in `localStorage`. The sign-in form has no autofocus after an expiry: the person is still typing. A 401 for a wrong password or code is not called an expiry (`sign-in-expired.spec.js`).
- **A page never sends another account's sign-in** (T-158). `localStorage` is shared by all tabs, so the stored token can become somebody else's while this page still shows the first person's text. App names its account once (`bindAccount`), and from the moment the stored token is another account's, `getToken()` returns null and `request()` throws, until the page is loaded again. So read the token only through `getToken()`, never from `localStorage`: a direct read sends this person's text as the other one (the sticky board did, on the way out).
- **A Live note never waits for the room, and never shows the connection beyond one dot** (v4.8.13, LIVE-1). The editor mounts once per note (key without the session), with the collab plugin registered at creation (`sharedMod`, the sharedDoc chunk preloaded when the server says shared editing is on) and holding the BODY only (front matter in the editor's `fmRef`, put back in front of every change it reports). Until `SharedSession.bound` the note is on the normal path (autosave, 409 merge, `registerOutsideMerge`); the session binds to the editor AS IT IS when the room is ready: an empty room is seeded from the editor's own ProseMirror doc (`prosemirrorToYXmlFragment` of `seedDoc()`, heading ids stripped), so the screen and the caret do not change; a room with text is joined at once only if this tab has nothing of its own (clean against the app's saved text in the editor's normalized form, `normalize()`, and still on the base the session started from, `startBase`); otherwise the tab keeps saving the normal way and binds once the room's serialized text EQUALS the editor's (`_waitForRoom`, checked every 400 ms). Do not three-way merge at bind: when the room had not yet taken in the tab's last normal save, the same line differed on both sides and diff3 kept it twice (`live-never-blocks.spec.js` (f), under `MDNEST_E2E_CPU=4`). Binding re-renders the whole document, which drops keyboard focus: `getSelection`/`setSelection` carry the caret AND focus across bind and unbind, or the rest of a word typed at that moment goes nowhere. `.editor-wrapper[data-shared=bound|apart]` says which, for specs. A tab that is apart AND the room's saver (everyone left, it came back first: the server gives the role to the first writer) would wait forever, since nobody else merges the file: `_saverJoin` saves its text the normal way (`saveNow`), and at the first moment it is all saved, GETs the file, three-way merges room and file, writes the result into the Y fragment WITHOUT the editor (`updateYFragment`; the editor's own doc when the merge equals the screen) and only then binds, so nothing on screen goes away (spec (h) samples every 50 ms). `mergeThreeWay` takes the longer side of a conflicting hunk only when BOTH sides are the base plus insertions and the longer contains the shorter (deleted whitespace does not count: the editor reports a trailing space mid-typing and drops it on write-back): the same typing reaches the file through the room and through a dropped tab's handover save, and diff3 kept the shared words twice. Never loosen it to "one side contains the other": that brings back a line the other side deleted. `handleFileChanged` merges an idle tab's reload through `showOutside` like the poll: a plain `setContent` dropped keystrokes typed just after a save, since "no local edits" is judged from App's late copy. "Clean" is decided by the editor against `savedContentRef`, never by App's `contentRef`, which lags (`markdownUpdated` is debounced). On bind App drops its queued autosave; `doSave` and its 409 merge stop when bound (the room saver merges the file, merging twice duplicates). When the socket goes, the session unbinds (`collabService.disconnect()`, ProseMirror history put back), hands App `{base, etag, text}` from the room's meta, and starts the next join from a FRESH Y.Doc: reusing the old one replays ops the saver has meanwhile merged from the file, which duplicates text (`live-never-blocks.spec.js` (f) checks every word once). Every awaited step of the session (the saver's file check, the room save's bookkeeping after its PUT, the saver's join) records `gen` before the await and stops if it moved (`_socketGone` bumps it), and `_applyFull` writes only into a bound editor: a file check that returned after the socket dropped applied the old file over the person's typing, and every later merge then kept a line twice (spec (i) holds that GET with `page.route`; either guard alone passes it, neither fails it). A session sends document updates only while bound or binding, and the saver confirms `yjs-saved` before unbinding or leaving, or a quick open-and-leave leaves the server holding "unsaved updates" (spec (g)). Room errors (full, too big) go back to the normal path with a console warning; only a lost write permission is read-only. `whyUnbound()` is logged to the console after 5 s, nothing more.
- **One websocket per visit** (v4.8.13). `/api/ws?token=` serves the whole visit; `collab.js` sends `{type:"join", ns, path, seq}` per note and drops every note message until the `joined` for the latest seq (server sends it before the note's presence), so nothing from the left note leaks in. The server (`collab/connection.go`) runs EVERY join through `Conn.Authorize`, the same check as the handshake (`WSHandler.authorize`); a refused join also leaves the old note; joins are rate limited (burst 20, 20/s); a join after the session token's expiry is refused and the socket closes at expiry. Losing access while in a note (`DropUsers`, or `access-changed` → `RecheckAccess`, also from the Redis backplane) takes a visit socket out of that note only (`note-left`, the client asks again); `DropUsers` then rechecks through `Authorize` under each conn's lock, so a join checked against the old list cannot stay. The per-note URL (`?ns=&path=`) still works for tabs from before, and a per-note socket that loses access is still CLOSED, since that client only rechecks by reconnecting. Client fallback for an older backend: no `joined` ever confirmed when the socket closes, or none within 2 s of a join, means per-note mode for the visit. The toolbar dot is "Connected" only once the server answers (a proxy can open a socket and pass nothing) and "Not connected" after `LIVE_DOWN_AFTER_MS` (2 s) down; no dot with live collaboration off.
