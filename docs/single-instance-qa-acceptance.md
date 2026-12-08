# BLACKICE single-instance QA acceptance

This QA workflow protects the user's existing BLACKICE profile by never running an
independent desktop test beside the normal installation.

## Design

The runner is `scripts/qa-single-instance-acceptance.mjs`. Without `--execute`
it only audits the normal Windows process, its exact profile/runtime record,
and visible top-level workspace windows.

An explicit `--execute` invocation additionally requires the normal and QA
executables, absolute separate profiles, versions, the *already-extracted* QA
payload fingerprint, a **keyless** provider configuration, a new report
directory, a tool-capable model identifier, and a free localhost port.

Before any shutdown, the runner:

1. Verifies one exact running normal process and one visible workspace,
   confirms no active model runs, and checks that the QA profile and report
   directory do not exist.
2. Verifies the extracted QA payload fingerprint and refuses to copy credentials
   into the disposable QA profile.
3. Starts an **independent Node watchdog process** and waits for its durable
   `watchdog-ready.json` receipt. If it cannot prove readiness, it does **not**
   shut down the normal app.
4. Records each irreversible lifecycle step before dispatching it.
5. Waits for independently observed native process shutdown and an empty
   desktop slot. It ignores stale runtime-file presence as proof of liveness.
6. Starts the packaged QA app **headlessly** in its disposable profile; a visible
   QA window is a test failure.
7. Executes two fictional applications on a loopback-only ATS fixture. The
   authoritative receipts come from the fixture server, not model assertions.
8. Stops the exact QA process, then launches the normal installation once in a
   **detached, unreferenced process group**, allowing it to survive termination
   of the disposable QA controller. Restoration confirms the authenticated
   local session and visible workspace rather than counting a spawn receipt.

During Goal polling, transient QA local-service failures are retried only for
read-only Goal and run-status GETs, with renewed native process-identity checks.
A repeated POST of the original Goal or any application is prohibited. Native
probe failures during restoration also receive bounded read-only retries;
no additional normal-app launch is permitted. A brief overlap of Electron
startup and workspace windows under **one verified normal PID** may be observed
for up to 90 seconds, but is never counted as restored or complete.

The watchdog is a separate OS process and survives termination of the runner.
It checks the runner's native process identity, requires a *durable*
`normal_quit_requested` record before recovery, never launches a second
normal app while QA exists, and uses durable exclusive claims to prevent
duplicate launches. A stuck disposable QA process may be terminated only via
a Windows handle whose creation time and executable image are verified against
the fresh profile/window observation. An unreadable or ambiguous observation
**blocks recovery** rather than guessing.

## Testing and release

- `node --test tests/qa-handoff-watchdog.test.mjs tests/qa-handoff-watchdog-service.test.mjs tests/qa-handoff-native-stop.test.mjs tests/qa-watchdog-external-process.test.mjs tests/qa-single-instance-acceptance.test.mjs`
- The read-only command must be used before every live attempt, using the
  *exact* normal profile, executable, and installed version.
- The `--execute` flag must never be supplied to test fixtures that copy the
  user's live profile or to re-use a prior QA directory.
- QA acceptance requires two distinct fixture receipts, zero invalid posts,
  a terminal `completed` Goal, and confirmed restoration of the normal app.
- A watchdog blocked state is **not** completion. Preserve the report and
  reconcile process identity manually; do not blindly replay a launch.
- The watchdog protects against an *owner-controller crash*, not arbitrary
  machine failure, loss of the watchdog itself, or conflicting external
  operators who start another BLACKICE concurrently.
- The previously built 2.40.135 installer predates these source changes.
  This workflow does **not** approve public release or in-place installation.
