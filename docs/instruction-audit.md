# Runtime instructions, skills, and execution audit

Open **Runtime** in the main navigation to edit BLACKICE's model-facing instructions, internal tool descriptions, and skills. **Config → Behavior & profile** separately holds **How BLACKICE works** (`SOUL.md`) and **About you** (`USER.md`).

## Edit future behavior

Runtime groups the available items into **System instructions**, **Planning & routing**, **Execution & browser**, **Internal tools**, and **Skills & methods**. Select an item, edit its applicable fields, and choose **Save changes**. **Discard draft** discards the unsaved edit. A failed or conflicting save keeps the draft for reconciliation.

| Item | Editable behavior |
| --- | --- |
| System and execution instructions | Model-facing text, name, description, source label, instruction role, list order, and enabled state |
| Internal tools | Description, enabled state, and descriptive input-schema metadata such as titles, examples, and defaults |
| Skills and methods | The effective Markdown procedure and its name |

Changing a tool's descriptive schema does not create executable actions or change its handler's required fields and validation rules. The **System / developer** and **Prompt** roles describe how an instruction is delivered; the selected provider's adapter supplies its supported message format.

The **System instructions** item holds the common execution instructions. Saving its text replaces that common block, including an explicitly empty value. The initial default is pinned to the profile as revision 0; later upgrades do not replace owner-edited content. Revisions and content hashes protect saves. **View shipped/observed original** shows the reference text, and **Restore** restores the item's available default or enabled state.

Changes apply to future turns. Active executions and their delegated workers retain the instruction snapshot they already received. Disabling a shipped instruction or internal tool changes future model exposure; it does not remove executable source code or historical receipts. Deleting a custom instruction removes that entry. Deleted skills remain available under **Deleted skills** for restoration.

`SOUL.md` supplies behavioral defaults, `USER.md` holds profile facts, and effective skills supply task procedures. The current user request supplies the task and its constraints. Tool schemas and host state describe actual operations and preconditions.

## Add and organize items

Choose **Add**, then select the kind of item:

- **Skill or method** creates a reusable Markdown procedure.
- **Instruction** creates an instruction for future turns. Choose its category, role, enabled state, and text; additional fields are under **More instruction settings**.
- **Internal tool (configure existing)** opens an existing BLACKICE tool for editing. This option does not implement a new tool.

Instruction categories organize the list; moving an item does not change when it is delivered. **New category** creates a category, and the selected item's **Category → Move** control changes its placement. **Manage categories** can delete a custom category while moving its items and child categories to the parent; the instructions and skills are retained. A creation whose category assignment fails can retry that assignment using the already-created item.

Owner skill edits replace the bundled text. Deleting a bundled skill does not silently restore the old copy. Skill reads use the effective owner-edited content; model context limits still apply.

## Inspect a saved execution

Expand **Historical execution audit (read only)** in Runtime, enter a saved run ID, and choose **Inspect execution**. Expand a captured section to read its text, source, layer, inclusion reason, revision, character count, and hash. Tool definitions have their own group for the descriptions and parameter guidance advertised to the model. Skill deliveries, context summaries, and delegated workers retain distinct captures.

Current saved instructions and historical execution snapshots are separate. Editing Runtime does not rewrite an earlier execution. Historical turns created before capture are labelled unavailable; current source is not substituted for missing historical payloads. Provider-owned hidden instructions remain outside BLACKICE's capture boundary.

The audit records instruction-bearing sections and final adapter additions. It does not duplicate ordinary task messages, conversation history, `USER.md` facts, or general tool outputs. An active [Goal](GOAL-MODE.md) is an explicit exception: its injected contract includes the objective and execution limits. Successful skill reads record the delivered procedure and source; identical repeated deliveries are counted without repeating the full body.

## Access and interpretation

The authenticated local owner UI manages the common instruction store with revision/hash checks. Model and direct structured file-write, patch, and undo handlers protect that store; reading the active instructions remains available. BLACKICE's unrestricted shell and native executables still run with the operating-system account's authority, so this application-level protection is not an OS sandbox.

The audit shows which sources were captured for an execution. It does not independently prove that every instruction was followed or that arbitrary natural-language instructions are mutually consistent.

Implementation: [Runtime editor](../public/next/workspaces/runtime.mjs), [instruction store](../lib/instruction-store.mjs), and [execution audit](../lib/instruction-audit.mjs).
