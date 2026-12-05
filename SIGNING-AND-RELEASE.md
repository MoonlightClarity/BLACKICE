# Build and publish BLACKICE for Windows

The standard Windows x64 installer is `Blackice-<version>-Setup.exe`. Its version comes from `package.json`. The per-user NSIS installer keeps the existing application identity and profile location.

Building an installer, publishing a release and installing it locally are separate steps.

## Build locally

Use a Windows x64 host. The declared Node.js minimum is 22.23.5; the Windows publisher uses **Node.js 24.22.2**. Use that same version when reproducing the publisher's build.

From the repository root in PowerShell:

```powershell
npm ci
npm test
npm run docs:check
node scripts/materialize-llama-repair.mjs
$env:BLACKICE_LLAMA_REPAIR_BUNDLE = Join-Path $PWD '.build/llama-repair'
npm run package:public
```

The materializer downloads and verifies the pinned runtime repair input in `.build/llama-repair`. Public packaging requires this directory and prepares the pinned CPU and Vulkan runtime bundles. The first build needs GitHub access. Later builds can reuse downloads whose checksums still match. See [bundled runtime provenance](docs/BUNDLED-LLAMA.md) for the source pins and runtime behavior.

`npm run package:desktop` is an alias for `npm run package:public`. Output normally appears in `dist/Blackice-Public-Windows`, with a manifest identifying the installer and its checksum. Packaging alone does not publish or install it.

The installer includes the current `RELEASE-NOTES.md` summary. Use the relevant Git tag to recover older version details.

### Run unattended source tests on Windows

For unattended source qualification, launch the long-running Node worker through WMI. Set `Win32_ProcessStartup.CreateFlags=16` (`CREATE_NEW_CONSOLE`) and `ShowWindow=0` (`SW_HIDE`).

Run the suite in that worker so its isolated test children inherit the hidden console. Do not detach the worker again or replace it with a launcher that has no console. Keep process isolation and the test logs.

Run the following commands inside that worker from the repository root, with Node.js 24.22.2 on its path. The native-browser setting enables the required delayed-navigation test and the other isolated Electron fixtures. Replace the example evidence directory with the destination for this run.

```bat
set "RELAY_LIVE_BROWSER_QA=1"
node scripts\source-suite-receipt.mjs "C:\work\BLACKICE-qualification\qualification"
```

The worker writes the complete test log and the versioned Windows source receipt to the evidence directory. Confirm a zero exit code and a passing receipt before preparing the publication request.

## Publish a release

A maintainer's release request authorizes the existing checks, merge, publication and outcome verification. Carry that authorization through the task and follow-up turns without asking for it again. Respect a prepare-only or no-publish limit when the maintainer set it; an assistant's earlier restriction does not create such a limit.

The [Windows publisher](.github/workflows/publish-windows-release.yml) runs automatically when a push to `main` changes `.github/release-request.json`. `workflow_dispatch` remains available as an optional manual path.

| Change or request | Result |
| --- | --- |
| Push to `main` that changes the release request | Starts the Windows publisher. |
| Request with `publish: true` | Publishes after the existing source and installer checks succeed. |
| Request with `publish: false` | Creates a draft. |
| Source or documentation push without a release-request change | Does not start publication. |

The request and its validation bind the release to an exact source commit, application fingerprint, source-test receipt and version. The fingerprint is the hash used to identify the application's contents. The workflow checks the installer, creates or verifies the source tag, uploads matching assets and validates the installed candidate. The release description comes from `RELEASE-NOTES.md` at the requested source commit.

Source tests do not replace installed-binary validation. A receipt for an older commit does not verify a newer one. After pushing a release request, verify that GitHub Actions actually started the `push` run for that commit. A normal documentation cleanup does not request a release.

## Review which development changes are included

Before building an installer, the existing workflow compares the candidate with the independently maintained remote `accepted-development` branch. This is the source lineage review: it checks whether the release contains the development work already accepted for integration.

Read the latest remote reference and use [the read-only lineage inspector](scripts/release-lineage-guard.mjs) against the proposed source before writing the acknowledgement. For a current local copy of the accepted reference, the inspection command is:

```text
node scripts/release-lineage-guard.mjs --repo . --candidate HEAD --accepted-ref refs/remotes/origin/accepted-development
```

Compare the local canonical development checkout with the accepted branch as well. The inspector's `--canonical` option accepts that checkout's path. GitHub Actions cannot see unpushed local work. The accepted branch represents work accepted for integration; do not reset it to the release branch merely to make the comparison pass.

Every new publishing request needs a `lineageReview` record with these fields:

| Field | Required value |
| --- | --- |
| `format` | `1`. |
| `acknowledged` | `true`. |
| `reviewedVersion` | The new release version. |
| `reviewedAppFingerprint` | The requested application's fingerprint. |
| `reviewedAcceptedTip` | The exact remote accepted commit, or `null` when unavailable. |
| `reviewedOutcome` | `included`, `omitted` or `unavailable`, matching the observed result. |
| `note` | A specific explanation of what was checked. |

The workflow repeats the comparison and rejects a missing or stale acknowledgement. A known omission can proceed when the acknowledgement matches and the warning remains visible. An unavailable remote baseline is reported as unverified. Draft requests also receive the warning.

The authorized releasing operator performs this review and records the acknowledgement. It is not another user-permission step and does not require the maintainer to repeat commit hashes in chat.

The review does not require every experimental branch or worktree to be clean. Classify relevant local changes, keep unrelated experiments out of the release decision, and preserve warnings even when source tests pass.

## Finish the local installation and cleanup

Prioritize the requested installation. Verify the restarted app and its saved profile, then finish any cleanup the maintainer authorized.

Remove build, staging and cache files only after checking that they can be regenerated and are no longer needed. Preserve user data and active source and dependency paths. Review unmerged branches for work that is still needed or has been superseded; a unique change is not, by itself, a reason to keep a branch forever. Broader cleanup remains limited to the maintainer's requested scope.

Record the previous version's rollback installer, SHA-256 and recovery location. A verified published installer can serve as the recovery location if no local copy is kept; make clear that recovery would then require a download. An installer for the current version supports repairing that version.

Report publication, verified local installation and cleanup separately. List completed removals and anything deliberately retained or blocked. Keep cleanup marked pending while authorized work remains. A successful publisher run or cleanup of an installer-test fixture does not establish that local cleanup is finished.

## Signing and installation

BLACKICE can distribute unsigned builds. Signing is optional unless the selected release configuration expressly requires it. An unsigned installer has no Windows-verified publisher identity. Matching its published SHA-256 confirms the file's bytes; it does not establish publisher trust or antivirus compatibility.

Do not add a paid certificate or another approval process as a blanket release requirement. Managed computers remain subject to their administrator's installation policies. Keep checks tied to build integrity and observed installation.

After release, use the GitHub release record for that tag's installer, checksum, source commit and verification evidence.
