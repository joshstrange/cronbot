# Cleanup pass after pieces 2 and 3

## Intent

Clear the small follow-ups parked during the daemon, the web UI makeover and
the MCP server, before the cutover makes cronbot the only scheduler. Each item
is minor alone. Together they cover a second daemon quietly damaging the first,
a web app nobody type-checks, and copy that disagrees with itself between
screens.

## Goals

- **Daemon**
  - Stop handlers are in place before anything can start a tick, so a stop
    during startup still winds down cleanly.
  - A second `cronbot daemon` exits at once and leaves the running one's
    health record alone.
- **Service files** give the daemon long enough to stop: launchd waits 30 s
  and systemd uses `KillMode=mixed`.
- **"Run now" on a finished job**: the refusal tells API clients that
  `consume: false` runs it without changing its status.
- **Type-checking**: the web app is type-checked as part of the root
  `typecheck`.
- **Web UI**
  - The two screens that say whether the daemon is ticking use one rule and
    show the same "last tick".
  - Group headers share one style.
  - A job that can't be scheduled says so, with the reason.
  - Wording is consistent across screens.
  - A job opened from the Calendar returns to the Calendar.
- **Relative times** ("in 3d") round to the nearest unit instead of down.
- **Licences**: the MCP SDK ships as a normal dependency of the CLI, so its
  licence files ship with it.
- **Unused dependency**: `pino` is removed from core.

## Non-goals

- No new features, API fields or routes beyond the Calendar job route.
- No changes to how the claude-reminders compatible API answers, except the
  added hint text.
- No restyling beyond making the two group-header styles one.

## Anti-goals

- **A cutover regression.** The shadow comparison must still pass.
  - It does not compare relative strings, so the rounding change is safe.
  - It does compare everything the compat API returns. Nothing else in that
    output changes.
- **A daemon lock that wedges.** A daemon that crashed must never stop the
  next one from starting. A pid file with "is that pid still alive?" checks
  can go wrong this way; a lock the OS releases when the process dies cannot.

## Decisions

| Item | Decision |
|---|---|
| N1 | In `runDaemon`, define `stop`, `stopWorker` and `onSignal` and install the SIGTERM/SIGINT handlers before the worker is spawned. |
| N2 | `runDaemon` takes `tryLock(paths().daemonLock)` (`stateDir/daemon.lock`, the same SQLite exclusive lock `tick.lock` uses) before anything else, including the `daemon_started_at` write. If the lock is held, it logs "another cronbot daemon is already running (it holds <file>); exiting" and exits 1. The lock is released on stop. |
| N3 | Shown only when the request body left `consume` out, since the web UI always sends it. The 409 for a non-pending job then adds: "To run it anyway without changing its status, send consume: false." |
| N4 | The `startDaemon` comment says it resolves after the first bind attempt, not "once listening". |
| launchd | Add `ExitTimeOut` 30 to the daemon plist. Fix the `TICK_STOP_GRACE_MS` comment: launchd now waits 30 s, past the 20 s tick grace. |
| systemd | Add `KillMode=mixed` (and `TimeoutStopSec=30`) to `cronbot.service`. |
| Type-checking | `vue-tsc` becomes a web devDependency. It gets a web `typecheck` script (`vue-tsc --noEmit`), which the root `typecheck` runs. Type errors it surfaces are fixed by type-only changes. |
| M3 | One exported `daemonTicking(daemon, checkedAt)` in `apps/web/src/doctor.ts`, used by MainLayout and SettingsPage. Both show "last tick" from the latest of `tick_started_at` / `tick_finished_at`. |
| M4 | Upcoming's group header and the Calendar agenda's day header use one shared class. |
| M8 | A pending job with no next fire and a `derived.error` shows "Can't schedule" with the error. |
| M9 | Use "Tomorrow at 9am", "Time zone" (not "Host timezone"), and the agent display name "Claude Code" / "Codex" everywhere, via one helper. |
| M11 | Add the route `calendar/jobs/:id`, named `calendar-job`: a full page, not master-detail. The Calendar agenda links to it, JobPage's Back goes to the Calendar, and the Calendar tab stays highlighted. |
| M13 | Correct `docs/web-ui.md` to what the app shows. |
| M14 | `schedule.ts` uses `format.ts`'s day-word helper instead of its own copy. |
| Filter toggle | The "Not scheduled" toggle is disabled while a filter query is set. |
| Rounding | `relative()` in core rounds to the nearest unit. The unit is chosen from the rounded value, so 59.6 minutes reads "1h", not "60m". |
| SDK | Add `@modelcontextprotocol/sdk` (same range as `packages/server`) to `apps/cli` `dependencies`, so tsup keeps it external. The bundle check must still pass. |
| pino | Remove it from `packages/core/package.json`. |

## Approaches

| | Approach | Trade-off | |
|---|---|---|---|
| A | One pass, five parallel tasks in two waves, split by file ownership | The fastest route; dependency changes are confined to one task so the lockfile never conflicts | **Picked** |
| B | One task per item | About 19 review cycles for one-line changes | Dropped |
| C | One big task | A single reviewer has to hold daemon, web and build changes at once | Dropped |

## Left to the builder

- The exact wording of the toggle's disabled hint, and of the M8 row. Both
  must stay in the app's existing voice.
- Whether `daemonTicking` returns a word/detail pair or a boolean plus an
  instant, as long as both screens use it.
