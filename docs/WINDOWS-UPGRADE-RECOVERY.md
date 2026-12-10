# Windows upgrade recovery (BLACKICE)

BLACKICE's installation and the user's saved work are separate. An upgrade does not prove success merely because Setup.exe exits or `resources/app/package.json` reports the requested version. A public installer requires its own source-bound Windows qualification; local upgrade completion additionally requires a live, authenticated desktop.

## Components and ownership

`scripts/windows-upgrade-bootstrap.ps1` is invoked by an elevated Windows operator/upgrade entry point **while the old application is still running**. It validates the requested Setup.exe against its release manifest, validates the installed baseline and profile, and copies itself only indirectly: it stages `windows-upgrade-controller.ps1` and `windows-upgrade-recovery.ps1` into a new directory *outside* the installed application. It registers one explicitly dispatched, on-demand controller task, not a recurring or time-triggered setup task. A `status=dispatched` receipt is **not** an installation result.

The external controller registers a scheduled, one-shot watchdog **before** stopping the old desktop. It takes a profile backup, invokes the original NSIS Setup.exe exactly once, and waits only for that setup process to exit, with a finite deadline. Waiting for its entire process tree could block indefinitely on a long-lived descendant. After Setup.exe exits successfully, the controller starts the recovery helper, waits for its process to finish, and reads the recovery receipt. The controller marks the upgrade `phase=complete` only after authenticated desktop readiness is verified.

The watchdog lives outside `%LOCALAPPDATA%\Programs\BLACKICE`. A failure or termination of the controller therefore cannot terminate the watchdog merely by replacing BLACKICE binaries. The watchdog holds an exclusive recovery lease, waits while the known installer remains active, and checks the candidate twice for stable exact identity. It verifies the installed BLACKICE executable version and SHA-256, the model runtime manifest and listed binary hashes, and the saved profile sentinel. It **never reruns Setup.exe, replays agent tools, or rolls back across uncertain installer writes**. If an appropriately matched BLACKICE desktop is already running, it does not launch another. Otherwise, it starts only that verified executable and checks the exact live PID and an authenticated loopback `/api/status` response in window mode. A minimized window is still considered running.

On success, the watchdog records an atomic `upgrade-recovery.json` result and retires its own Windows task, including the associated controller task. On failure, it records `blocked` or `failed`, with the reason, without claiming success. If the controller fails **before** launching any installer, it can safely restart the previously verified executable when its hash is unchanged; no uncertain new installer action is replayed.

## Controlled invocation

Use the canonical release-qualified Setup.exe, its matching `blackice-public-release.json`, and the expected **installed executable SHA-256 from that same release's Windows install-validation evidence**. They are different hashes: the Setup.exe SHA-256 is *not* the installed `BLACKICE.exe` hash.

In an elevated PowerShell session, an example invocation using explicit local paths is:

```powershell
$root = "$env:LOCALAPPDATA\Programs\BLACKICE"
$profile = "$env:APPDATA\Relay"
$release = "C:\Trusted\BLACKICE-release"
& "C:\Trusted\BLACKICE-source\scripts\windows-upgrade-bootstrap.ps1" `
  -SetupPath (Join-Path $release "Blackice-X.Y.Z-Setup.exe") `
  -ReleaseManifestPath (Join-Path $release "blackice-public-release.json") `
  -ExpectedExecutableSha256 "<verified installed BLACKICE.exe SHA-256>" `
  -PreviousVersion "X.Y.W" `
  -InstallRoot $root `
  -ProfileRoot $profile
```

The bootstrap files must be copied and authenticated from the intended source version, not downloaded from an unverified third party. Refuse an unexpected installed version. Do not supply the live user's profile to any regression fixture.

The returned stage folder contains `bootstrap.json`, `session/upgrade-session.json`, and on verified completion `session/upgrade-recovery.json`. These records are separately bound. Preserving the original incomplete receipt is deliberate: **do not rewrite historical `phase=installing` records as completed after a manual restart**. A separately verified manual-recovery report may establish the installed version without falsifying the automatic upgrade result.

## Windows qualification and known limits

Tests use disposable synthetic Windows installations, synthetic HTTP servers, and synthetic profiles; they do not stop or alter the user's BLACKICE process. Key regressions are in `tests/windows-upgrade-recovery.test.mjs`. Additional operator-run fixture evidence demonstrates a complete on-demand Task Scheduler bootstrap, and recovery after forcibly terminating a disposable controller during installation.

This mechanism addresses a plausible process-tree wait stall and an independently observed automatic-restart failure. The cause of the original 2.40.150 controller interruption is not fully proven, because its log ended at `installing` and Task Scheduler Operational logging was disabled.

The watchdog does not claim true model-inference functionality, readiness beyond an authenticated desktop, or preservation of a running Goal across unverified external changes. It does not create an unattended or recurring updater. Source changes alone do not qualify an installer: a **new** exact Windows source-suite receipt and isolated Windows installer-validation receipt are required for the next release.
