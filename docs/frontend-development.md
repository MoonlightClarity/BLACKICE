# Native frontend development

Use `blackice_frontend` to inspect and operate BLACKICE's desktop window or profile its Electron process. This is a maintainer tool: it uses the existing connector's `commands:run` access and does not start a model.

This guide describes the current source. Check the tool schema attached to your connection before calling it. After an app update, a connected client may still advertise an older schema. Refresh that client's existing BLACKICE connection if actions or fields are missing.

## Choose a target and action

`target: "frontend"` selects the app window's renderer. `target: "main"` selects the actual Electron host process through Node's inspector. DOM snapshots, screenshots and UI input use the frontend target.

| Action | What it returns or does |
| --- | --- |
| `state` | Window and process IDs, window size and zoom, memory and CPU use, event-loop timing, and application process metrics. |
| `snapshot` | The app's top-level DOM text and controls, with refs, values, visibility and rectangles. Password and one-time-code values are redacted. Use `snapshotOptions` to change text and control limits; the result reports truncation. |
| `screenshot` | A PNG of the app window. Supply `rect` to capture part of it. |
| `evaluate` | JavaScript evaluated through `Runtime.evaluate`, including asynchronous expressions and supplied protocol options. |
| `cdp` | A raw Chrome DevTools Protocol `method` and its `params`. Frontend subtargets can use `sessionId`. |
| `events` | Saved protocol events, a paging cursor and overflow counts. Options can clear returned events or change the buffer limits. |
| `interact` | Click, fill, press, scroll or drag using controls from a current snapshot. |
| `recording` | Start, inspect or stop a browser-tab recording, or extract a frame from a saved WebM. Omit `target` for this action. |

Raw protocol replies, evaluation exceptions and protocol errors keep their original details.

## Inspect and operate the app

1. Take a `snapshot`.
2. Copy its `documentId` to `expectedDocumentId` and its URL to `expectedUrl`.
3. Call `interact` with the observed control `ref` and the required `operation`.
4. Take another snapshot to check the result.

Use the current DOM controls and their CSS rectangles for input. Raw frontend input methods such as `Input.dispatchMouseEvent` are also available. A scaled screenshot preview is for inspection; its image pixels are not automatically valid input coordinates.

Each new action needs a new `requestId`. Read its returned job with `blackice_get_job` until it settles before relying on the result.

## Profile a slow interaction

On the chosen target, send `Profiler.enable`, optionally `Profiler.setSamplingInterval`, then `Profiler.start`. Reproduce the interaction and send `Profiler.stop`.

For example, this starts profiling the Electron host after profiling has been enabled:

```json
{
  "requestId": "frontend-investigation-main-start",
  "action": "cdp",
  "target": "main",
  "method": "Profiler.start",
  "params": {}
}
```

Debugger sessions stay attached across calls. Compare the process IDs returned by start and stop to confirm that they refer to the same process. The profile includes the tool's own requests as well as application work, so keep the recording focused on the reported delay.

## Record a browser failure

`action: "recording"` captures one existing native browser tab. Get its exact `tabId` from the browser tab list and omit `target`. Recording starts only when requested, contains no audio, and stops after `durationMs`: 60 seconds by default, with a maximum of 5 minutes.

```json
{
  "requestId": "browser-debug-start-1",
  "action": "recording",
  "operation": "start",
  "tabId": "TAB_ID",
  "durationMs": 30000
}
```

Read the completed start job, then reproduce the failing interaction. Use its `recordingId` to check or stop the capture:

```json
{"requestId":"browser-debug-status-1","action":"recording","operation":"status","recordingId":"RECORDING_ID"}
```

```json
{"requestId":"browser-debug-stop-1","action":"recording","operation":"stop","recordingId":"RECORDING_ID"}
```

The finished result gives the paths, byte counts and SHA-256 hashes of a playable WebM and a JSON timeline. They are saved under the profile's `data/frontend-development/recordings` directory.

The timeline records the tab, UTC start and stop times, elapsed time, chunk timecodes, and request and job IDs. Compare these with action timestamps to find the relevant part of the video. Encoding is asynchronous, so this supports approximate timing comparisons rather than exact per-frame input timing.

To inspect a frame as an image, supply the saved WebM path and a timestamp in milliseconds:

```json
{"requestId":"browser-debug-frame-1","action":"recording","operation":"frame","path":"C:\\recordings\\browser-tab-ID.webm","atMs":1500}
```

The result reports both the requested and decoded times. Saved recordings can be inspected after an app restart; restarting never resumes a capture. Selecting another tab leaves the recorded tab unchanged. Closing that tab, reaching the time limit or shutting down normally finishes the recording.

Recordings appear under **Config → Storage & Data → Temporary files**. Those controls can schedule deletion at the next startup or enable automatic cleanup of temporary files. Starting a recording does not change the cleanup preference.

Recording failures are reported. If a start or stop reply is lost, read the original job before attempting another action. The video shows what rendered; use the resulting page state and action receipts to decide whether a recovery worked.

## Recover saved results

BLACKICE saves each direct action as a job. On the same connection, repeating the same `requestId` with identical arguments retrieves that job instead of repeating the action. If a reply is lost, read the original job. If the connection changes, inspect the original result and effects before deciding what to do next.

Small results and screenshots are returned inline. Larger results are saved under the profile's `data/frontend-development` directory. The receipt gives the absolute path, SHA-256, byte count, format and original success status. The saved JSON includes the complete original result and image data.

Large PNGs are also saved separately when possible. An oversized screenshot can return a scaled preview of the same captured frame while preserving the exact original PNG. A large `Profiler.stop` result can therefore be recovered from disk without stopping the profiler again.

Cancellation reports whether the action was dispatched and whether native execution may continue. Closing the controller releases its debugger sessions and listeners; it leaves the app window open.

## Use the local HTTP interface

The desktop exposes `POST /api/development/frontend` to its authenticated local session. Send the same argument object used by the tool. Read the job at `GET /api/development/frontend/jobs/:jobId`; `offset`, `limit` and `includeImages` control the returned result.

Remote callers use `blackice_frontend` and `blackice_get_job` through their existing connector access. The local HTTP routes reject remote development requests.

## Focused verification

From the repository root:

```text
node --test tests/desktop-frontend-devtools.test.mjs tests/frontend-devtools-tool.test.mjs tests/frontend-devtools-integration.test.mjs
node tests/desktop-frontend-native.mjs
```

The native acceptance test starts a separate Electron fixture. It checks DOM evaluation, raw input, screenshots, preserved events and errors, both process profilers, and normal window closure. It does not attach to or terminate the live BLACKICE instance.
