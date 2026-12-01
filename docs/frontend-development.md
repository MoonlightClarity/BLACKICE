# Native frontend development

> **Status: Engineering reference.** This describes a source implementation or internal contract, **not a guarantee for every installed or published version**. Verify the relevant source revision and release notes before applying operational details.

`blackice_frontend` operates the actual BLACKICE desktop window and Electron main
process. It is registered by the desktop host through the existing direct
connector and uses the connection's `commands:run` authority. It adds no separate
confirmation prompt, method allowlist, or model worker.

## Actions

| Action | Result |
| --- | --- |
| `state` | Actual window and process identities, window geometry and zoom, process memory/CPU, event-loop measurements, and application process metrics. |
| `snapshot` | Current DOM text and controls with values, visibility, and rectangles. Text/control truncation is explicit; `snapshotOptions` changes the requested limits. |
| `screenshot` | A PNG captured from the actual desktop window, optionally restricted to `rect`. |
| `evaluate` | Arbitrary JavaScript through `Runtime.evaluate`, including asynchronous expressions and caller-supplied protocol options. |
| `cdp` | A raw DevTools Protocol `method` and `params`; frontend subtargets may include `sessionId`. |
| `events` | Buffered protocol events with cursor, explicit overflow counts, optional clearing, and caller-adjustable event/byte capacity. |
| `interact` | Click, fill, press, scroll or drag against a current snapshot's control refs and document identity. |
| `recording` | Explicitly start, inspect or stop a bounded browser-tab recording, or decode a frame from a saved WebM. |

`target: "frontend"` selects the app renderer. `target: "main"` selects a native
Node inspector session in the actual Electron host process, not a helper process.
DOM snapshots and screenshots belong to the frontend. Raw protocol responses,
evaluation exceptions, and protocol errors retain their native details.

## Profiling a reported interaction

Use separate request IDs for each action. On either target, send
`Profiler.enable`, optionally `Profiler.setSamplingInterval`, and
`Profiler.start`. Interact with the real window, then send `Profiler.stop`.
Debugger sessions remain attached across calls, so start and stop address the same
process. Compare the process IDs in their receipts.

For example, the start call for the Electron host is:

```json
{
  "requestId": "frontend-investigation-main-start",
  "action": "cdp",
  "target": "main",
  "method": "Profiler.start",
  "params": {}
}
```

For `interact`, copy `documentId` from a current snapshot into `expectedDocumentId`, copy its URL into `expectedUrl`, and use the observed control `ref` with the chosen operation. Take another snapshot after input to verify the result. Use observed DOM controls and their rectangles for input. Raw input methods such
as `Input.dispatchMouseEvent` work on the frontend target. Keep the investigation
focused on the reported interaction; the resulting profile includes the tool's
own requests as well as application work.

## Record a browser failure

`blackice_frontend` also supports `action: "recording"` for model-driven browser debugging. This captures one existing native browser tab, not the desktop or other tabs. Omit `target`; supply the exact `tabId` from the browser tab list. Capture starts only on an explicit tool call, records video without audio, and stops automatically after `durationMs` (default 60 seconds, maximum 5 minutes).

```json
{"requestId":"browser-debug-start-1","action":"recording","operation":"start","tabId":"TAB_ID","durationMs":30000}
```

Inspect the returned durable job, then reproduce the specific failing interaction. Use the returned `recordingId` to inspect or stop that capture:

```json
{"requestId":"browser-debug-status-1","action":"recording","operation":"status","recordingId":"RECORDING_ID"}
```

```json
{"requestId":"browser-debug-stop-1","action":"recording","operation":"stop","recordingId":"RECORDING_ID"}
```

The finalized result identifies a playable WebM and a JSON timeline under the profile's `data/frontend-development/recordings` directory, with byte counts and SHA-256 hashes. These recordings are included in **Config → Storage & Data → Temporary files**. The existing controls can review and schedule their deletion at the next startup, or automatically clear temporary files on startup when that preference is enabled. Recording does not enable that preference or start automatically. The timeline includes tab identity, UTC start/stop timing, elapsed time, chunk timecodes, and the start/stop request and durable job IDs. Compare these with action-receipt timestamps to narrow down the relevant video interval. Capture and encoding run asynchronously, so this is approximate timing evidence, not a frame-exact measurement of input dispatch.

A model can inspect a frame as an image without needing video input support. Use the saved WebM path and a video timestamp; the response reports the requested and decoded times:

```json
{"requestId":"browser-debug-frame-1","action":"recording","operation":"frame","path":"C:\\recordings\\browser-tab-ID.webm","atMs":1500}
```

Frame inspection works on saved recordings after an app restart. Starting the app never resumes capture. Selecting another tab does not change the recorded tab; closing the captured tab, reaching the time limit, or graceful shutdown finalizes it. A recording failure is reported explicitly. After a lost start or stop response, recover its original durable job instead of issuing another start. Recording shows what rendered; use the resulting page state and action receipts to verify whether a recovery succeeded.

## Durable results

The direct execution ledger owns action identity and recovery. Repeating the same
request ID with identical arguments retrieves the saved job instead of repeating
the native action. After a transport interruption, retrieve that job's result.

Small results and screenshots are returned inline. Results that exceed the
ledger's inline size are saved completely under the profile's
`data/frontend-development` directory. The durable receipt contains their absolute
path, SHA-256, byte count, format, and original success status. The JSON artifact
contains the complete original tool result, including original image data.
Oversized PNGs are also saved separately when possible. A profile returned by
`Profiler.stop` therefore remains recoverable without repeating the stop call.

Cancellation records whether dispatch occurred and whether native execution may
continue. Closing the controller releases only its own debugger sessions and
listeners; it does not close the app window.

## Local development transport

The desktop also exposes `POST /api/development/frontend` through its existing
authenticated local HTTP session. The body is the same tool argument object.
Read the returned job at `GET /api/development/frontend/jobs/:jobId`, with
`offset`, `limit`, and `includeImages` for result paging. Remote connector callers
use `blackice_frontend` and `blackice_get_job` with their existing grant.

## Focused verification

```text
node --test tests/desktop-frontend-devtools.test.mjs tests/frontend-devtools-tool.test.mjs tests/frontend-devtools-integration.test.mjs
node tests/desktop-frontend-native.mjs
```

The native acceptance test starts an isolated Electron fixture and checks actual
DOM evaluation, raw input, screenshots, event/error preservation, both process
profilers, and normal window closure. It does not attach to or terminate the live
BLACKICE instance.
