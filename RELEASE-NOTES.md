# BLACKICE release notes

This file describes the current Windows release. Earlier changes and installer evidence are available in [GitHub releases](https://github.com/MoonlightClarity/BLACKICE/releases) and Git history.

## BLACKICE 2.40.98 — Interface, browser, and Windows fixes

### Models and settings

- Model-picker counts now say what they count: visible or matching models and connections. Hidden saved connections are listed separately from **Add a provider** setup options. Custom API connections remain separate even when they share a name or model ID.
- Routine provider health updates no longer reset the picker's controls, keyboard focus, or scroll position. Actual model and provider changes still update the list.
- A delayed hide or restore response can no longer replace newer provider settings.
- Explicit output limits accept positive safe integers consistently in the interface, saved settings, and direct tool. The model or provider can still impose a smaller limit. Direct provider configuration can also restore the provider's default output policy.
- Changing a Config section resets that section's scroll position. Troubleshooting checks saved restart results when opened. App connections distinguish loading, no connections, a failed first load, and older results retained after a refresh fails.

### Browser and tool results

- A browser tab query for one conversation returns that conversation's summary. A general query can still find saved conversations with no open tabs.
- Browser observations omit controls and text hidden inside a closed native details section. The section's summary remains visible, and its contents appear after expansion.
- Each result records whether its own browser action was sent. A later read no longer inherits that flag from an earlier navigation. If a click or other input happened but reading the resulting page failed, the result preserves both facts.
- Browser tool definitions include the shared arguments and limits needed by clients. BLACKICE still checks which arguments are valid for the chosen action.
- Skill titles are read from the Markdown body, without confusing headings in the YAML metadata block for the title. Invalid direct-tool calls explain which argument constraint failed without echoing arbitrary submitted values.

### Windows startup and idle settings

- Restores the missing helper for inspecting settings that can interrupt unattended work, including power, screen saver, Dynamic Lock, presence, and managed policy. Inspection does not change Windows settings.
- When setup is explicitly requested, it keeps backups, reports settings it cannot verify, preserves managed policies, and checks the result of attempted changes.
- Startup checks distinguish disabled, unknown, mismatched, and stale entries. Installer maintenance can repair a recognized old path for an enabled entry belonging to the current BLACKICE profile. It preserves Windows approval state and leaves unrelated or unrecognized entries alone.
- The application fingerprint now includes the packaged PowerShell and C# helpers. Installer checks require both idle-helper files and run the installed helper's read-only inspection.

## What was checked

The audit covered Chat and model selection, active Goals, Browser, all Config sections, Runtime, installed native files, startup, and the release/install process.

A local browser pilot checked a form with text, selection, checkbox, and file inputs. It also checked confirmation and prompt dialogs, expandable details, nested scrolling, shadow-root and same-origin iframe controls, and navigation history. It did not submit real external forms as a test.

Focused regression tests covered the fixes above: provider identity and counts, picker stability, delayed settings responses, output limits, conversation-specific tab queries, hidden details, action-result reporting, tool definitions, skill metadata, diagnostics, Config navigation, restart recovery, connection loading, and packaged helpers.

Windows setup changes were tested with isolated substitutes for operating-system calls. Checks on the actual computer were read-only. Startup migration was tested against an isolated registry fixture before the authorized installer maintenance step.

Publication uses the existing complete Windows source checks and checks of the exact installer. The recorded results are tied to the source version and built files. The per-user installer preserves the Relay profile. Consult the release manifest for signing status, checksums, and actual verification results.

## Practical limits

- External clients must refresh their tool catalogs to see newer arguments. This release cannot replace definitions already cached by another app.
- Managed Windows settings and settings that cannot be read remain marked as managed or unverified. Inspection does not apply changes, and installation does not change power or lock preferences.
- Goals require BLACKICE and the Windows computer to remain available. Their results also depend on the selected model. These fixes and tests do not prove that a real-world objective succeeded; review the saved results for that task.

## Previous Windows releases

The provider discovery, concrete reasoning choices, saved continuation evidence, browser dialog, input binding, screenshot preview, and MCP compatibility fixes from 2.40.97 remain included. The corresponding release tags retain their original verification details.
