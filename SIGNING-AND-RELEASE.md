# Windows packaging and publication

BLACKICE's standard Windows x64 artifact is Blackice-<version>-Setup.exe, with the version taken from package.json. The per-user NSIS installer preserves the existing application identity and user profile location. Packaging does not publish or install the result.

## Build locally

Use a Windows x64 host. The declared Node.js minimum is 22.23.5; the Windows publisher uses **Node.js 24.22.2**. Use the publisher's version when reproducing its build. From the repository root in PowerShell:

```powershell
npm ci
npm test
npm run docs:check
node scripts/materialize-llama-repair.mjs
$env:BLACKICE_LLAMA_REPAIR_BUNDLE = Join-Path $PWD '.build/llama-repair'
npm run package:public
```

The materializer downloads and verifies the pinned repair input in `.build/llama-repair`. Public packaging requires that input directory and prepares the pinned CPU and Vulkan runtime bundles automatically. The first build needs GitHub access; later builds reuse checksum-verified downloads. See [bundled runtime provenance](docs/BUNDLED-LLAMA.md) for the source pins and runtime behavior.

For unattended Windows source qualification, launch the actual long-lived Node worker through WMI with `Win32_ProcessStartup` fields `CreateFlags=16` (`CREATE_NEW_CONSOLE`) and `ShowWindow=0` (`SW_HIDE`). Run the suite in that process so ordinary isolated test children inherit its hidden console; do not re-detach the worker or replace it with a no-console launcher. Preserve the suite’s process isolation and file logs.

The package command builds a local candidate. The package:desktop command is an alias. Build output normally appears in dist/Blackice-Public-Windows with a manifest identifying the installer and its checksum.

The installer includes the current RELEASE-NOTES.md summary, not hundreds of old individual source notes. Versioned historical details can be recovered from the relevant Git tag.

## Publication

When the maintainer asks for a release, carry that authorization through the existing checks, merge, publication, and outcome verification without asking for permission again. Continuing the same authorized release carries that authorization across turns. Preserve prepare-only or no-publish limits only when they actually come from the maintainer; an assistant's earlier restriction is not a maintainer instruction.

The Windows publisher runs automatically when a push to `main` changes `.github/release-request.json`. `workflow_dispatch` remains available as an optional manual path. An ordinary source or documentation push **without editing the release request does not trigger publication**.

The request binds an exact source commit, application fingerprint, source-test receipt, release version, and publish/draft intent. The workflow must qualify the installer, create or verify the source tag, upload matching assets, and validate the installed candidate. Its release description uses RELEASE-NOTES.md from the requested source commit.

Do not substitute a passing source test for installed-binary validation, or treat an old receipt as evidence for a newer commit. A normal documentation cleanup is not a release request.

## Finish local release work

Prioritize the requested installation. After the restarted app and saved profile are verified, complete the authorized cleanup of audited regenerable build, staging, and cache artifacts. Preserve durable user data and active source and dependency paths. Review unmerged branches and unique changes for current purpose or superseding work; uniqueness alone is not a retention reason. Apply broader cleanup only within the maintainer’s explicit scope and after checking dependencies.

Record the previous-version rollback installer's version, SHA-256, and recovery location. A verified published installer may be that location when a local copy is not retained; report that recovery then requires a download. A retained current-version installer provides current-version repair.

Report publication, local installation verification, and cleanup separately. Keep cleanup pending or incomplete while authorized work remains, and report completed removals plus any deliberate retention or blocker. Publisher success and disposable installer-test cleanup do not establish that local cleanup finished.

## Source lineage review and acknowledgement

The normal push-to-main release request continues to trigger publication automatically. Before building an installer, the existing workflow checks the independently maintained remote accepted-development branch and records the exact ancestry finding in the GitHub Actions summary. This warning does not require all experimental branches or worktrees to be clean.

Every new publishing release request must explicitly include a lineageReview record with format 1, acknowledged true, reviewedVersion matching the new release, reviewedAppFingerprint matching its application fingerprint, reviewedAcceptedTip matching the remote accepted commit (or null if unavailable), reviewedOutcome equal to included, omitted, or unavailable, and a specific note describing what was checked. Run the read-only lineage inspector against the proposed source and latest accepted ref before editing the acknowledgement. The workflow independently recomputes the finding; omitted, changed, absent, or stale acknowledgement blocks publishing. A known omission may proceed with matching explicit acknowledgement and a visible warning. A missing remote baseline is reported as unverified, not as successful inclusion. Draft-only requests still receive the warning. Publication requires the matching verified lineageReview record, completed by the authorized releasing operator. This technical acknowledgement does not add a separate user-permission step or require the maintainer to repeat commit hashes in chat.

The accepted-development reference represents only changes actually accepted for integration; it is not automatically reset to a release branch. This workflow cannot inspect unpushed local work, so the reviewer must compare the local canonical development worktree to the accepted branch before acknowledging. Keep this review proportional and do not block unrelated experiments.

## Signing and user choice

BLACKICE may distribute unsigned builds; signing is optional unless expressly required by the selected release configuration. An unsigned file has no Windows-verified publisher identity. A matching published SHA-256 verifies artifact bytes, not publisher trust or antivirus compatibility.

Do not make a paid certificate or additional approval process a new blanket release prerequisite. On managed devices, applicable administrator security policies still govern installation. Keep release checks tied to concrete build integrity and observed installation, without inventing new gates.

After a successful release, use the GitHub release record for that tag's actual installer, checksum, source commit, and verification evidence.
