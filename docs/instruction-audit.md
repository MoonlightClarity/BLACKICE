# Edit instructions and review past runs

Open **Runtime** to edit the instructions, tool descriptions and skills BLACKICE gives to its models. **Config → Behavior & profile** holds two separate documents: **How BLACKICE works** (`SOUL.md`) and **About you** (`USER.md`).

## Change future behavior

1. Select an item in Runtime. The main groups are **System instructions**, **Planning & routing**, **Execution & browser**, **Internal tools**, and **Skills & methods**.
2. Edit the fields available for that item.
3. Choose **Save changes**. Choose **Discard draft** to drop an unsaved edit.

If saving fails or another session has changed the item, BLACKICE keeps your draft. Read the latest saved version and reconcile the difference before saving again.

| Item | What you can edit |
| --- | --- |
| System and execution instructions | The text given to the model and, where available, its name, description, source label, instruction role, list order and enabled state. |
| Internal tools | The description, enabled state and descriptive input guidance, such as titles, examples and defaults. |
| Skills and methods | The Markdown procedure and its name. |

Editing a tool's description or input guidance does not implement a new action or change the code's required fields and validation. **System / developer** and **Prompt** select how instruction text is delivered; the provider adapter uses the message format supported by that provider.

The **System instructions** item holds the common execution instructions. Saving replaces that whole block. Saving an empty value intentionally makes it empty. BLACKICE keeps the initial default as revision 0 and preserves owner edits across upgrades. Revision numbers and content hashes prevent an older editor from overwriting a newer save.

**View shipped/observed original** shows the available reference text. The restore button depends on the item: **Restore skill**, **Restore tool defaults**, **Enable custom layer**, or **Restore shipped layer**.

Changes take effect on future turns. A running execution and its delegated workers keep the instruction snapshot they already received. Disabling an instruction or tool changes what future turns receive; it leaves the executable code and past records intact. Deleting a custom instruction removes that entry. Deleted skills can be restored from **Deleted skills**.

### How the sources fit together

| Source | Purpose |
| --- | --- |
| `SOUL.md` | Behavioral defaults. |
| `USER.md` | Saved facts and preferences about the user. |
| Skills | Procedures for particular tasks; reads use the current owner-edited version. |
| Current user request | The task and its constraints. |
| Tool definitions and current host state | Available operations, required arguments and conditions for using them. |

## Add and organize items

Choose **Add**, then choose the kind of item:

- **Skill or method** creates a reusable Markdown procedure.
- **Instruction** creates instructions for future turns. Choose a category, role, enabled state and text. Additional fields are under **More instruction settings**.
- **Internal tool (configure existing)** opens an existing BLACKICE tool for editing. It does not create an executable tool.

Use **New category** to create a category. Use the selected item's **Category → Move** control to move it. Categories organize the list; moving an item does not change when its instructions are delivered.

**Manage categories** can delete a custom category and move its items and child categories to the parent. The instructions and skills are kept. If an item is created but assigning its category fails, retry the category assignment using the same item.

Editing a bundled skill replaces its bundled text. Deleting it does not silently bring back the old copy. Models receive the effective saved procedure, subject to their context limits.

## Inspect a past execution

1. Expand **Historical execution audit (read only)** in Runtime.
2. Enter a saved run ID.
3. Choose **Inspect execution**.
4. Expand a captured section to read its text and details.

Each section identifies its source, instruction layer, inclusion reason, revision, character count and hash. Tool definitions have a separate group showing the descriptions and argument guidance given to the model. Skill deliveries, context summaries and delegated workers have separate captures.

Editing Runtime does not change past snapshots. Older turns that predate capture are labelled unavailable; BLACKICE does not fill the gap with today's instructions. Instructions hidden inside a provider's service are outside BLACKICE's capture.

The audit captures instruction text and the final additions made by the provider adapter. It does not copy ordinary task messages, conversation history, `USER.md` facts or general tool outputs. An active [Goal](GOAL-MODE.md) is an exception: the injected Goal instructions include the objective and execution limits. Successful skill reads record the procedure and its source. Identical repeat deliveries increase a count instead of copying the body again.

The audit shows what was captured for a run. It cannot prove that the model followed every instruction or that all natural-language instructions agree with one another.

## Developer notes: access and saved revisions

The authenticated local owner UI changes the common instruction store using revision and hash checks. Structured file-write, patch and undo handlers protect that store from direct edits; reading the active instructions remains available.

These checks apply within BLACKICE. Shell commands and native programs still run with the operating-system account's permissions, so the instruction-store checks do not create an operating-system sandbox.

Implementation: [Runtime editor](../public/next/workspaces/runtime.mjs), [instruction store](../lib/instruction-store.mjs), and [execution audit](../lib/instruction-audit.mjs).
