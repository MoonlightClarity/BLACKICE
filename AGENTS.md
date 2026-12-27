# BLACKICE development instructions

## Preserve the maintainer's intended behavior

The maintainer owns product and release decisions. Do not silently replace existing functionality with a more restrictive workflow, security precaution, approval gate, or manual step. If a concrete concern exists, describe it and preserve the requested behavior unless a real higher-priority limitation prevents it. A change to both an implementation and its tests can still be a regression when it changes the user's requirements. When asked to integrate, release, or clean up, perform that task through the existing workflow. Do not invent release checklists, extra full-suite reruns, stand-alone validation scripts, audits, archival rules, or new prerequisites; investigate concrete failures directly, and do not turn routine maintenance into a process project without an explicit request.

## Release authorization

When the maintainer asks for a release, carry that authorization through the existing checks, merge, publication, and outcome verification without asking for permission again. Continuing the same authorized release carries that authorization across turns. Preserve prepare-only or no-publish limits only when they actually come from the maintainer; an assistant's earlier restriction is not a maintainer instruction.

## Windows release publication contract

- A push to `main` that changes `.github/release-request.json` **automatically starts** `.github/workflows/publish-windows-release.yml`. This is an intentional release request, not an ordinary source push.
- `workflow_dispatch` remains available as an *additional* manual recovery path, not the required publication path.
- An ordinary source push that does not change `.github/release-request.json` does **not** start the Windows publisher.
- `publish: true` publishes after the **existing** source and installer qualification succeeds; `publish: false` requests a draft. Packaging alone does not publish.
- Do **not** remove or narrow the automatic trigger because manual dispatch seems safer. Do not add extra confirmations, approvals, paid signing, or other new publication prerequisites without the maintainer's explicit instruction.
- When editing release behavior, consult `SIGNING-AND-RELEASE.md` and run `node --test tests/release-publication-contract.test.mjs`. Do not rewrite the specification and its tests merely to make an unauthorized behavior change pass.
- **Purpose of the source-test receipt gate.** The receipt exists to prevent an isolated worktree from publishing a stale branch that has not been integrated: it binds a witnessed suite run to the exact source fingerprint, commit, and unchanged tree for the release request. Ancestry/integration is proven by git (fast-forward/merge-base) and the accepted-development lineage acknowledgement below; the fingerprint binding proves the tested bytes are the shipped bytes. The receipt does not prove the branch is current, and a green suite does not substitute for those checks.
- **No retry-until-green.** A full-suite receipt run that fails on unrelated tests which pass standalone is a flake to record, not a reason to re-roll the whole suite until it passes; each re-roll also weakens the receipt's meaning ("passed at least once" is not "is sound"). Record the flake, the standalone re-runs, and the changed-file results. Do not invent extra full-suite reruns as a release prerequisite (see "Preserve the maintainer's intended behavior").
- **Local install is never gated by publication proof.** Installing a verified local build on the maintainer's own machine is a separate leaf from public release qualification; do not defer it behind a CI receipt, and do not present a CI receipt failure as a reason the fix cannot be installed locally.
- The maintainer explicitly authorized one release-lineage gate on 2026-11-27: verify the independently accepted development tip, present any omission or unverifiable baseline as a prominent warning, and require explicit, release-fingerprint-bound acknowledgement before publishing. The authorized releasing operator performs the verification and records this acknowledgement; it is not a separate human confirmation or a request for the maintainer to repeat hashes in chat. Preserve automatic release-request triggering; do not add a manual dispatch requirement or blanket dirty-worktree gate. Do not suppress the warning merely because all source tests pass.
- After committing a release request, verify an actual GitHub Actions run with event `push` for that commit. A green local test is not proof that publication started; preserve existing evidence and investigate if the run is missing.

The fast behavior check is a functional regression check, **not** an additional release approval or security gate. Only an explicit maintainer request changes this contract.

## Documentation hygiene

Keep tracked documentation small and current. Do not commit temporary investigations, model experiments, run logs, handoffs, per-version release-note files, or documentation-status inventories as permanent reference. Update existing guidance only when a user or maintainer actually needs it; otherwise let tests and Git history record development. No special documentation release or recurring review ritual is required.

- **Keep `RELEASE-NOTES.md` compact (past 3–5 releases only):** GitHub Releases renders installer **Assets** below the release notes body, so long release notes bury download links. Keep `RELEASE-NOTES.md` capped at the **most recent 3–5 releases** with concise, high-signal bullets; whenever adding a new release, move older entries to `RELEASE-NOTES-ARCHIVE.md` and keep the archive link at the bottom. Never let `RELEASE-NOTES.md` grow unbounded, and keep `.github/workflows/publish-windows-release.yml` bounded to at most the latest 3 releases so download links stay immediately visible on every release page.
