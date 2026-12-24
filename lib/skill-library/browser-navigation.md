# Browser Navigation and Continuity

Use when opening a page, following navigation, inspecting visual or embedded obstacles, recovering stale controls, resuming browser work, or reusing and closing completed task pages.

## Open and identify the page

For a fresh task, open the supplied URL or find the relevant source. An empty tab list means there is no tab to reuse; open the target. For a continuation, reuse the task's matching tab or reopen its last confirmed URL.

When the user needs the current live page, use `action:"handoff"` with its observed `tabId`, `expectedUrl` and `expectedDocumentId`. It attaches that same page to BLACKICE's Browser workspace, preserving the session, unsaved form state and task ownership. Read `handoff.status` and `handoff.windowVisible` in the result; the action does not require or consume an observation receipt. The user can return through the Chat workspace, and the task can continue with the same tab after a fresh observation.

When `relay_page` is attached, use `inspect` to read a listing or a form in one call. Review the full returned set of rows and destinations together. For a form, send all known answers in one `form` call with the observed tab, URL and document ID. Include the observed `submitRef` when submission is authorized and the form is ready. The host resolves each field against current page state. Use the returned field outcomes and any newly revealed questions to continue. For individual `relay_browser` calls, batch only when later inputs are already known or can be bound via `relay_batch` or `relay_page` `form`; otherwise observe first (**observe → one mutation → observe its result → next dependent mutation**). Do not batch unlinked fills, clicks, selects or uploads on the same tab from one older snapshot. Parallelize only independent reads or work on different pages with independent preconditions. After a rejected stale input, refresh the observation and choose a current control rather than replaying remaining calls from that stale batch. Use the observation returned by a mutation to act on its current control refs in the same turn. Request another snapshot when the result lacks the current control you need. For actions that require an `observationReceipt`, copy the fresh receipt from that same-tab observation. Never guess or reuse a receipt, and do not issue dependent input in the same speculative model batch as its observation. Refresh the page when access or loading is stuck, then inspect it again.

After navigation, check the current URL, title, and expected content. If a click leaves the original page unchanged, check whether the link opened a new tab and inspect that destination. Wait briefly for expected loading content, then use a confirmed direct link or the site's search if necessary.

## Inspect complex SPAs (Accessibility Tree, Locators, and Visual Marks)

On heavy React, Shadow-DOM, or virtualized pages (such as LinkedIn feeds or job boards):

1. **Prefer scoped or Accessibility-Tree snapshots** before paginating large structure trees:
   - `snapshot` with `view:"ax"` extracts Chromium's Accessibility Tree across Shadow DOMs and portals without walking thousands of wrapper nodes.
   - `scope:"dialog"`, `scope:"main"`, or `scope:"viewport"` restricts returned controls to the open modal, primary content, or currently visible screen area.
2. **Use semantic `locator` targeting** on `click`, `hover`, `fill`, `select`, `scroll`, or `snapshot` when DOM clutter or React re-renders make refs brittle:
   - e.g. `locator:{role:"textbox", within:"dialog"}`, `locator:{role:"button", name:"Start a post", within:"main"}`, or `locator:{placeholder:"What do you want to talk about?"}`.
   - If multiple matches remain, pass `nth` or narrow with `within` / `exact:true`.
3. **Use Set-of-Marks (`marks:true`) for icon-only or visual layouts**:
   - Call `action:"screenshot", marks:true` (optionally with `scope:"viewport"` or `scope:"dialog"`).
   - Click or hover a badged target with `mark:N`, `expectedUrl`, and `expectedDocumentId` instead of manual coordinate math or repeated `Tab` presses.

## Inspect page structure

Use `action:"snapshot", view:"structure"` when you need the page's parent/child relationships, form grouping, frame boundaries or open shadow roots. Structure node IDs are local to that observation; only a node's existing `ref` is an input target. Keep that ref with its returned tab and frame identity. A structural node without a ref is descriptive.

Check `frameCoverage`, `frameErrors`, `observation` and `truncated`/structure limits before concluding that missing content is absent. Remove a text query to inspect the surrounding page. If a large result is archived, use `relay_context_page` with the returned reference to read omitted structure or page through form fields. Archived content describes its capture time; obtain a current observation before using old control refs.

## Record a stateful sequence when useful

Before filling or submitting a multi-step form, or starting another stateful UI sequence, use recording proactively when seeing the sequence will help verify the outcome or recover from a missed transition. Recording is an ordinary browser capability; choose it as part of the task without waiting for an error or enabling a debug mode.

Start with `action:"recording", operation:"start", tabId` and save the returned `recordingId`. Reuse the owned capture if already active. Continue working on the live page during its bounded duration. After the interaction, stop with `operation:"stop", recordingId` or use the completed clip. For a transient change on a known completed clip, call `operation:"review", recordingId` directly to see the latest recorded input. If the sequence leaves a detail ambiguous or the visible value conflicts with the task, inspect that panel’s full-size frame at its `actualTimeMs` before acting. Use `operation:"events"` to identify an earlier input and pass its `eventSequence` to review it. For other times, or a catalog that offers individual frames, use `operation:"frame", recordingId, atMs` with a recording-relative timestamp.

A frame is evidence of what was visible at that time. Match it to action receipts and the observed page or destination record to determine what happened. It does not supply a current control ref or observationReceipt. Use the current live observation for the next input. Inspect again when it has changed or lacks the intended target. Preserve any uncertain submission while checking the destination. After an uncertain start or stop response, use recording `status` before starting again. Recordings are temporary; delete a completed capture with `operation:"delete", recordingId` when it is no longer useful.

## Use the current form and action contract

Follow the attached action contract. If the calling interface renders the input as unknown, use `relay_browser` with `action:"describe"`; set `query` to one returned action name, such as `"back"`, to obtain that action's actual JSON Schema and examples generated from its branches. Substitute current observed values for the illustrative IDs, refs, receipts and paths in those examples.

Open a URL with `open`; reuse a tab with `navigate`, `tabId` and the destination `url`. Explicit navigation needs no prior-page receipt. For fill/select/click/hover/upload using a current returned control ref, pass the current tabId and ref; an extra receipt or document identity is unnecessary on that route. For back, forward, reload and suspend after a mutation, pass tabId and the latest usable same-tab observationReceipt; omit expectedUrl and expectedDocumentId. Coordinates and chooser uploads have their own identity requirements in the published schema.

Use each receipt for one mutation and copy the next receipt from its returned observation. If the error says missing-after-observation, use the receipt already returned; inspect again when it is unavailable or the page has changed. Inline and archived page results preserve tabId, url, documentId and any observationReceipt at the top level. The nested browserObservation adds a bounded selection of controls; it is not a different receipt source. Never guess or reuse a receipt.

For a key press, use the attached key and modifier contract: for example, `key:"a", modifiers:["Control"]` for Select All. Use a shortcut spelling only when the attached schema explicitly supports it; never combine that spelling with separate modifiers or assume arbitrary chord strings are supported. Use a supported named key such as `Enter` only as listed by this tool. For ordinary text replacement, prefer fill with text, including `text:""` to clear; do not recreate it with a guessed shortcut sequence.

For a native select, choose an exact value from its current options, not a guessed label or value. For BROWSER_SELECT_NOT_NATIVE, open the custom picker, inspect the visible options, and use their current refs. After a selection changes filters, URL, or required fields, inspect the resulting state before the next selection. A reported stale reference after input may mean the selection already took effect; check the current selected value instead of repeating it.

Snapshots mark the actual focused control with `focused:true` and describe sampled dialog, listbox, menu and open popover regions in each frame's `interactionContext`. A control's `interactionRegion` is a descriptive region ID, not an input ref. Controller relationships appear only when the page explicitly declares `aria-controls` or `aria-owns`; a visible listbox can exist without either relationship or `aria-expanded`. These observations are frame-local and do not prove that the embedding frame is exposed. Large archived observations prioritize the observed focus and region controls; inspect the archive for omitted controls.

For BROWSER_TARGET_COVERED, read the blocker and pointer observations, then inspect the current foreground UI. Distinguish clipped or offscreen controls from a popup masking the background page. Use the observed close/cancel control when appropriate. For a transient search suggestion, menu or popover, one page-directed `press` with `key:"Escape"` and the current identity/receipt required by its published contract can dismiss it; inspect the result before choosing another input. Verify that the region closed and the intended control is exposed, while preserving the current URL, session and unsaved form state. Do not force the covered target, hide site DOM, or repeat speculative dismissal keys. After BROWSER_INPUT_FOCUS_CHANGED, inspect the current field and use its ref before sending more keys.

A capture timeout does not prove the page is empty. Make one fresh observation of the same tab; use text and current refs for ordinary controls when they provide enough evidence. When the task needs visual information, obtain a current screenshot before interpreting or acting on it. After repeated identical failures, preserve the exact state and pursue independent authorized work.

For sign-in, list the existing exact-origin credential first. CREDENTIAL_EXISTS means reuse its current identifier and revision, not generate another password. Bind credential operations to the observed username/password refs. If the authentication helper reports that this form is unsupported, follow its supported credential-fill route and the page's ordinary observed controls, then verify sign-in. Do not repeat the unsupported helper with the same arguments.

## Inspect a visual or embedded obstacle

1. Inspect the intended tab without a text filter before concluding that content is absent. A provider name, iframe, or frame-local capture does not establish that a challenge is visible. Use a current screenshot to inspect visual content and the surrounding page.
2. If no obstacle is visible, continue the normal authorized workflow and observe its result; required UI may appear only after the surrounding action. If expected content is still loading, wait briefly and inspect again before choosing an input.
3. When a challenge or other visual control is visible, read its actual instructions and use the available native controls. Prefer current element refs. For a screenshot-based click, convert the image point to CSS coordinates using that screenshot's imageScale: x = imageX / imageScale.x and y = imageY / imageScale.y. Keep the same tab, URL and document identity. Do not assume image pixels equal CSS pixels or invent a drag capability.
4. Use a visible refresh or accessibility alternative when it addresses the observed problem. Re-inspect each new stage before acting; old coordinates or a previous challenge answer may no longer apply. Preserve filled work, and reconcile any uncertain submission before refreshing or retrying.
5. Verify the resulting page or record. Dismissing or completing an obstacle does not by itself complete the surrounding task. If this route remains blocked, record the exact observed limitation and continue independent authorized work.

## Real-time canvases and sustained input (`action: "vision"`)

1. Ordinary `click` and `press` actions are discrete one-shot inputs (down and immediate release) and require a fresh `observationReceipt` between mutations; they cannot hold a key or mouse button continuously or react at frame rate.
2. When a page hosts a real-time canvas, WebGL/WASM/Ruffle stage, interactive simulation, or game requiring held keys (`hold_key`), held mouse buttons (`hold_button`), continuous pointer steering, or frame-rate visual tracking, switch to `relay_browser` `action:"vision"` instead of chaining single `click`/`press`/`screenshot` calls.
3. Lifecycle: `start(tabId, fps, roi)` -> `watch(motion, colors, templates, regions, mask, scroll, preview:true)` -> `loop(controller or rules, wakeOn, maxDurationMs, preview:true)` -> `stop`. Call `relay_browser` `action:"describe", query:"vision"` for the exact schema and working examples.
4. `loop` with `preview:true` returns an annotated PNG and a usable `observationReceipt`, and automatically releases all held inputs on exit.

## Recover from an input error

1. Read whether the tool sent the input.
2. If it was rejected before dispatch, take a fresh snapshot of the intended tab, find the control again, and retry with its current reference and required document identity.
3. If dispatch is unknown, inspect the page or destination record before repeating a send, submission, booking, or other change.
4. If one route fails, try another route that reaches the same requested page. Continue independent work while an uncertain effect is being checked.

A successful click establishes that input was sent. Verify the resulting page or record before claiming the task succeeded.

## Reuse and close completed task pages

1. Read tabs and record the baseline; track exact tab IDs opened by this task. Reuse the task's matching page when continuing work. Preserve personal/pre-existing pages and foreign pages.
2. Reuse or close completed owned pages incrementally as work progresses. Save their useful results first, then inspect for unfinished forms, pending effects, unresolved dialogs, running downloads and resumable work. Apply these checks before navigating a page to new work as well as before closing it. Keep anything still needed by the user or another task, including work awaiting input.
3. Keep `inUse` marks while pages are needed. Use `relay_browser` with `action:"tab_mark", inUse:false` only to release your own completed task mark; never clear a user or another task's mark.
4. Close the chosen task-created page with `relay_browser`, `action:"close", browser:"relay"` and its exact `tabId`. Await the native tool result, then call `action:"tabs"` to verify removal. After an uncertain close, inspect its receipt and current tabs before retrying; an already absent tab needs no new close.
5. Close a task-created folder only after verifying it is empty. Task settlement alone does not establish that a page is finished; preserve unfinished work for continuation.

## Preserve what lets the next step continue

Record the confirmed URL, last action, whether it dispatched, observed result, and next step when handing off or pausing. Keep a partly filled form distinct from a submitted one.

Example: a stale click receipt says “not dispatched.” Refresh the snapshot and select the current control. A timeout after Submit instead calls for checking the confirmation page or saved submission.
