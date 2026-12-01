# BLACKICE storage management

Open **Config → Storage & Data**. The panel has **Usage**, **Workspace files**, **Automatic cleanup**, **Delete saved data**, and **Cleanup history** views.

Usage reports on-disk byte and file counts for BLACKICE-managed categories. The measured total excludes unmanaged directories and is not the entire installation size. Opening the panel or changing views does not delete data or select items for deletion.

## Review and schedule deletion

Use **Workspace files → Review workspace files** to inspect individual files and folders in managed workspaces. Select the items you want to remove, then choose **Review selected files for deletion**. Linked or unsupported entries cannot be selected.

Alternatively, open **Delete saved data** and select whole categories. You can combine individual workspace items with other categories, but cannot select both individual items and the entire **Workspace files** category.

| Category shown in the UI | Contents |
| --- | --- |
| Chats & activity | Saved conversations, provider threads, run history, archived events, and task state |
| Knowledge & plans | Saved knowledge, learning, and planning records, including retained legacy files |
| Projects & schedules | Project, schedule, workflow, and inbox records; working-directory files remain |
| Workspace files | Documents, code, and other files in BLACKICE-managed working directories |
| Action history & undo | Durable tool receipts, prior outcomes, and file-patch undo records |
| Attachments & downloads | Stored attachments, application documents, downloads, recordings, and saved media |
| Saved passwords | BLACKICE password-vault and mirror records |
| Temporary files | Frontend-development artifacts, runtime probes, and diagnostics |

Review the selection, type `DELETE SELECTED DATA`, and choose **Schedule deletion on next startup**. This queues the request; deletion runs at the next BLACKICE server startup before the affected stores load. **Cancel scheduled cleanup** cancels a pending request before it starts.

Individual workspace selections are checked against the preview when scheduled and again at startup. If an item or its contents changed, cleanup stops for review instead of deleting the changed selection. Refresh and select the current items again.

Custom external working directories are neither traversed nor deleted. Workspace deletion is permanent. Deleting action history removes undo and prior-action evidence. Deleting saved passwords does not sign out websites or clear site data.

## Preserved data and automatic cleanup

Usage also measures categories that this screen cannot delete:

- **Browser data:** browser profiles, signed-in sessions, tab state, and website storage.
- **App settings:** saved runtime preferences and retained planning configuration.
- **Browser cache:** Electron rendering caches that may already be open.
- **Files from earlier versions:** retained Workbench virtual-machine files, which may contain saved work.

Some categories include files from retired features. Their inclusion in storage usage does not make those features active.

In **Automatic cleanup**, enable **Automatically clear temporary files when BLACKICE starts** and choose **Save preference** to remove temporary diagnostics and troubleshooting data on later startups. Chats, workspace files, action history, passwords, and browser data remain. Automatic eviction of durable action receipts is not enabled.

## Cleanup status and recovery

The pending record is saved in `data/storage-cleanup-pending.json`. It progresses from queued to applying before removal, then is removed on success or retained as failed on error. A failed or interrupted request is not automatically replayed. Cancellation cannot restore files already removed; unreadable saved state leaves earlier deletion uncertain.

Active direct-execution ownership defers cleanup. Symlinks and unsupported filesystem entries are not traversed.

**Cleanup history** shows the last completed report, retained in `data/storage-cleanup-report.json`. The panel also reports a pending request or startup warning when one exists.

## Local API

Storage management uses the authenticated local session. The remote gateway and server reject remote storage-management requests.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/storage/overview` | Category counts, pending request, policy, last report, and startup warning |
| `GET /api/storage/workspace?parent=…&offset=…` | Browse managed workspace entries; use returned IDs for selections |
| `POST /api/storage/cleanup` | Queue category IDs and/or `workspaceEntries` IDs with `confirmation: "DELETE SELECTED DATA"` |
| `POST /api/storage/cleanup/cancel` | Cancel the queued request with an empty object |
| `POST /api/storage/policy` | Save `autoClearTemporaryOnStartup` as a Boolean |

For example, `{"categories":["conversations"],"confirmation":"DELETE SELECTED DATA"}` queues conversation cleanup. Workspace selection accepts IDs returned by the workspace endpoint, not arbitrary deletion paths.

Implementation: [storage panel](../public/next/workspaces/settings-storage.mjs) and [storage manager](../lib/storage-management.mjs).
