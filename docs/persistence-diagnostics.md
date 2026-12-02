# Diagnose local settings saves

Persistence diagnostics help investigate failures while BLACKICE initializes or saves browser and tool connection settings. They are off by default. Enabling them records extra timing and error details; it does not change retries or how settings are written.

## Enable diagnostics for a server launch

Set `BLACKICE_PERSISTENCE_DIAGNOSTICS=1` before starting the server. For a source checkout in PowerShell:

```powershell
$env:BLACKICE_PERSISTENCE_DIAGNOSTICS = '1'
npm start
```

The setting applies to servers launched from that shell while the variable remains set. After stopping the server, remove it before the next launch:

```powershell
Remove-Item Env:BLACKICE_PERSISTENCE_DIAGNOSTICS
```

Existing records remain subject to the normal storage limits. This setting does not upload them automatically. A support export requested by the user can include the sanitized records.

## What is recorded

Records use the local diagnostics store. Its defaults are three 256 KiB files, 1,000 retained events and 128 pending records. Each persistence operation emits at most 64 events.

The records contain a fixed set of fields: operation, phase, source and destination roles, elapsed time, attempt number, process-local sequence, Node error code, `errno`, `syscall`, numeric Node/libuv/OS versions and platform. The support export supplies the application version.

Source and destination are roles such as `temporary` or `live`, not filesystem paths. Records exclude error messages, stacks, credentials, URLs and user content. Browser and tool connections share the tracing code, so both currently use the `browser-settings-init` and `browser-settings-save` operation names.

## Interpret the result

| Recorded value or event | What it establishes |
| --- | --- |
| A write or rename failure | The final saved state may be unknown. The error alone does not prove that nothing changed. |
| `rename-reported-success` | The rename promise completed. It does not prove that the data reached physical storage or establish what another writer did. |
| `errno` | The value exposed by Node. BLACKICE does not capture the native Windows last-error value; `nativeWin32Error` stays `null`. |
| `node-system-error` | The record has an allowed error code and syscall plus a numeric `errno`. Ordinary errors and aggregate failures keep an unknown origin. |
| Cleanup `ENOENT` | The temporary item was already absent. This is informational. |
| A cleanup failure | Cleanup failed in its own phase. It does not reverse an earlier reported rename success. |

These records do not identify antivirus, indexing or file-sharing locks as the cause of a failure.

## Developer API

Use `createPersistenceTrace(record, operation)` from [persistence-diagnostics.mjs](../lib/persistence-diagnostics.mjs). Its `run` method measures a phase. Pass the same trace to `renameWithRetry` to record each rename attempt.

Diagnostic recording is best effort. Records can be dropped at the configured limits, and synchronous or asynchronous failures in the diagnostic writer are contained. They must not change the original settings write result or replace its thrown error.

The store's limits and sanitization are implemented in [diagnostics.mjs](../lib/diagnostics.mjs). The connection save paths are in [mcp.mjs](../lib/mcp.mjs).
