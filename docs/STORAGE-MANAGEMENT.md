# Manage BLACKICE storage

Open **Config → Storage & Data** to see disk usage, review saved files, and schedule cleanup. Its views are **Usage**, **Workspace files**, **Automatic cleanup**, **Delete saved data**, and **Cleanup history**.

The usage totals cover the BLACKICE-managed categories listed on this screen. They do not include every file in the installation or files in custom external working folders. Opening a view does not select or delete anything.

## Delete selected workspace files

1. Open **Workspace files → Review workspace files**.
2. Browse the managed workspace and select the files or folders to remove. Nothing is selected by default. Linked or unsupported items cannot be selected.
3. Select **Review selected files for deletion**.
4. Check the listed items, type `DELETE SELECTED DATA`, and select **Schedule deletion on next startup**.

This saves a cleanup request. The files are removed at the next BLACKICE server startup, before the affected data is opened. Reloading only the interface does not perform this cleanup. Use **Cancel scheduled cleanup** to cancel a request before it starts.

BLACKICE checks selected workspace items against the preview when you schedule them and again at startup. If an item or its contents changed, it stops for review. Cancel the old request if one is pending, refresh the list, and select the current items again.

Workspace deletion is permanent. Custom working folders outside BLACKICE's managed locations are neither scanned nor deleted by this screen.

## Delete old chat context

Open **Delete saved data → Delete old chat context** and choose a date. BLACKICE selects eligible context archives last modified before the start of that day in your local time. **Include today** includes archives through the time of the preview.

Choose **Preview cleanup** to see how many archives qualify, what space can be recovered, and how many archives are protected. The **Delete** button applies the reviewed selection immediately and reports the space recovered. Your chat messages remain available. BLACKICE keeps context needed by active or resumable work.

## Delete a category of saved data

Open **Delete saved data**, select the categories, review the selection, then use the same confirmation phrase and **Schedule deletion on next startup** control.

You can combine individual workspace items with other categories. You cannot select both individual workspace items and the entire **Workspace files** category.

| Category | What is removed |
| --- | --- |
| **Chats & activity** | Saved conversations, provider threads, run history, archived events, and task state |
| **Knowledge & plans** | Saved knowledge, learning, and planning records, including retained files from retired features |
| **Projects & schedules** | Project, schedule, workflow, and inbox records; working-directory files remain |
| **Workspace files** | Documents, source code, and other files in BLACKICE-managed working folders |
| **Action history & undo** | Saved tool results, records of earlier actions, and file-patch undo data |
| **Attachments & downloads** | Stored attachments, application documents, downloads, and saved media, including recordings stored there |
| **Saved passwords** | BLACKICE's saved password store and browser-copy records |
| **Temporary files** | Troubleshooting captures, browser recordings, frontend-development files, and runtime diagnostics |

Deleting **Action history & undo** removes the records used to undo file patches and check the outcome of earlier actions. Deleting **Saved passwords** does not sign out websites or clear their site data.

Some categories contain files left by retired features. Those files are still counted even though the feature no longer runs. Use **Open saved schedule history** from the Usage view to inspect retained schedules and results.

## Clear temporary files automatically

In **Automatic cleanup**, enable **Automatically clear temporary files when BLACKICE starts**, then select **Save preference**.

This clears temporary diagnostics and troubleshooting files on later startups, including browser recordings stored with those diagnostics. Chats, workspace files, action history, passwords, and browser data stay saved. Durable action results are not automatically removed.

## Data this screen preserves

The Usage view also measures these categories, but cannot delete them:

| Category | What it contains |
| --- | --- |
| **Browser data** | Browser profiles, signed-in sessions, saved tab state, and website storage |
| **App settings** | Saved runtime preferences and retained planning configuration |
| **Browser cache** | Files Electron uses to render the app; some may already be open |
| **Files from earlier versions** | Retained Workbench virtual-machine files that may contain saved work |

## Check cleanup results

**Cleanup history** shows the last completed cleanup report. The panel also shows pending requests and startup warnings.

If cleanup fails or is interrupted, BLACKICE does not automatically repeat the request. Review the reported problem and the files that remain before scheduling another cleanup. Cancelling a request does not restore files already removed. If its saved state cannot be read, the app may be unable to determine whether an earlier removal finished.

Cleanup is deferred when another active BLACKICE process owns the direct-execution stores. Symbolic links and unsupported filesystem entries are not followed or removed through this workflow.

## Local API reference

Storage management requires an authenticated local session on the computer running BLACKICE. The remote gateway and server reject remote storage-management requests.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/storage/overview` | Read category counts, pending cleanup, policy, last report, and startup warning |
| `GET /api/storage/workspace?parent=…&offset=…` | Browse managed workspace entries and get selection IDs |
| `POST /api/storage/context-retention/preview` | Review eligible context archives using `beforeDate` and the local midnight’s `timezoneOffsetMinutes` |
| `POST /api/storage/context-retention/apply` | Delete the reviewed context archives using their `previewId` |
| `POST /api/storage/cleanup` | Queue category IDs and/or `workspaceEntries` IDs with `confirmation: "DELETE SELECTED DATA"` |
| `POST /api/storage/cleanup/cancel` | Cancel a queued request; send an empty object |
| `POST /api/storage/policy` | Save the Boolean `autoClearTemporaryOnStartup` preference |

For example, this queues conversation cleanup:

```json
{
  "categories": ["conversations"],
  "confirmation": "DELETE SELECTED DATA"
}
```

Workspace selections use IDs returned by the workspace endpoint, rather than caller-supplied deletion paths.

Pending requests are stored in `data/storage-cleanup-pending.json`. The state changes from `queued` to `applying` before the first removal. On success, the pending record is removed and the report is written to `data/storage-cleanup-report.json`; an error leaves a `failed` record. An `applying` or `failed` request is not replayed automatically.

Implementation: [storage panel](../public/next/workspaces/settings-storage.mjs) and [storage manager](../lib/storage-management.mjs).
