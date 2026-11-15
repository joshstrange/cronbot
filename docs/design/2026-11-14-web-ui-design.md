# Web UI and the single daemon

Status: design, approved · 2026-11-15

This is the second of cronbot's four pieces (see `docs/architecture.md`). It adds:

1. **A web UI** (`apps/web`) for viewing, adding and editing jobs, a calendar, and the run
   history. That history includes quiet runs and the agent's one-line reason.
2. **One daemon in place of two services.** `cronbot daemon` runs the scheduler tick, the HTTP API
   and the web UI in a single resident process, on a single port.

## 1. Why

cronbot's agents now decide for themselves whether to interrupt the user, so most runs end quietly.
Those quiet runs are still worth reviewing ("what did episode-health find this week?"), and the CLI
is a poor place to browse history or plan a calendar. The user wants a clean, featureful place to:

- see what will run and when, with repeating and one-off jobs told apart at a glance;
- add and edit jobs without remembering CLI flags;
- review what ran, especially the quiet runs and why the agent closed them;
- use it from a phone over a private network such as Tailscale.

Running two services (an API server plus a separate 60-second tick job) was a deliberate
robustness choice in piece 1. The user would rather have one process to install and watch, so this
piece consolidates them and keeps the robustness through other means (§4.2).

## 2. Goals, non-goals, anti-goals

**Goals**

- A phone-first, desktop-friendly UI with these screens: Upcoming (default), Job detail with run
  history, Add/Edit, Calendar, Activity and Settings.
- One process, one port: `/v1/*` API, `/ui/*` web UI, `/v1/health`.
- Sign in once per browser with a one-time link from the CLI, including a QR code for phones.
- Every time shown in the UI is computed by the server with the same code the dispatcher uses.

**Non-goals (this piece)**

- Editing `config.toml` from the browser. Settings is read-only apart from Devices.
- Multiple users or roles. Whoever signs in is the user.
- Exposure on the public internet. That is piece 4 (OAuth). This UI is for loopback and private
  networks only.
- Approving remotely created jobs (piece 3). The UI shows an `awaiting_approval` status chip and
  nothing more.
- Browser push notifications and live push updates. Polling is enough for now.

**Anti-goals: the work fails even if it technically works when**

- **The UI shows a time the dispatcher disagrees with.** No due-time, recurrence or timezone math in the
  browser. The browser only formats instants the server sent, in the browser's local zone. Presets
  ("tomorrow 9am", "in 1 week") are sent to the server as names and resolved there, in the job's tz
  (my call, from the review).
- **A login link can be replayed.** Links are single-use and expire in 10 minutes.
- **A hung web request silently stops the scheduler.** See §4.2.
- **A job gets a looser permission mode than allowed.** The UI only offers allowed modes, and the
  server refuses anything else.
- **A new job lands in a folder its agent can't start in.** The UI only offers the agent's trusted
  folders. The server keeps today's rule: an untrusted folder is a warning, not a refusal, so the CLI
  and an existing job's folder still work. The form shows that warning (my call, from the review).
- **Delete or Done happens on a single mis-tap.** Destructive actions confirm.

## 3. Approaches considered

**Building and serving the UI**

| | Approach | Trade-off | |
|-|---|---|---|
| A | **A Quasar SPA (`apps/web`), built to static files, served by the daemon at `/ui`** | Same origin as the API, so no CORS. One address to reach from a phone. Uses the browser-safe `@cronbot/client` the monorepo already reserved for this. | **Picked** |
| B | A separate web server on its own port | A second process and address, CORS, and the token in the browser. All cost and no benefit. | Dropped |
| C | Server-rendered (Quasar SSR) | SEO and first paint don't matter for a personal tool, and it adds a Node render step to the server. | Dropped |

**Processes**

| | Approach | Trade-off | |
|-|---|---|---|
| A | Keep two services (API service + a 60 s tick job) | Most robust to a hung server, but two things to install and watch, and two logs. | Dropped (user preference) |
| B | **One daemon: HTTP + tick loop in a worker thread + watchdog** | One service. A crash restarts both within seconds (KeepAlive/Restart). A hang is covered by the watchdog (§4.2). | **Picked** |

**Ports.** One port, picked: the API at `/v1`, the UI at `/ui`, on the existing `serve.port`
(default 7477). Two ports (UI on its own port, proxying `/v1`) was offered and declined.

**Stack** (the user's call): Vue 3, Quasar, Vite, Pinia and vue-router, matching the user's other
projects.

## 4. The daemon

### 4.1 Shape

`cronbot daemon` replaces both `cronbot serve` and the separate tick service. One process:

- **HTTP** (Hono, as today) on every `serve.hosts` address at `serve.port`:
  - `/v1/*` is the API;
  - `/ui/*` serves the built web assets. Unknown `/ui/*` paths return `index.html` for client-side
    routes;
  - `/` redirects to `/ui/`.
- **The tick loop** runs in a `worker_threads` worker with its own SQLite connection. It runs
  `dispatch.tick()` every 60 s, aligned to the minute, with the same lock, caps and dry-run-free
  behaviour as today. A late tick (after sleep or wake) simply runs. The due predicate is absolute,
  so nothing is lost.
- **The mailbox drain** (piece 1, M1) runs in the main thread every 2 s, as `serve` does today.
- A **heartbeat**: the worker writes `last_tick_started_at` and `last_tick_finished_at`, and any
  error, to a small `daemon_state` table. The UI (Settings → Doctor) and `cronbot doctor` show them.

`cronbot serve` stays as a deprecated alias of `daemon` for one release. `cronbot tick` stays as a
command for `--dry-run`, manual runs and tests, and it shares the same lock, so a manual tick and the
daemon's tick never overlap.

### 4.2 Keeping the scheduler independent of HTTP

- The tick runs in a separate thread, so a slow or blocked request handler on the main event loop
  cannot delay it.
- **The watchdog** runs in the main thread. The daemon logs why and exits non-zero, and
  launchd/systemd restarts it, when either:
  - no tick has *started* for 3 minutes while the process is awake, or
  - one tick has been running for more than 15 minutes.

  (My call, from the review: "no tick finished in 5 minutes" would also fire on a legitimately long
  tick and miss a loop that stopped scheduling quickly.)
  "Awake" means the wall clock advanced by roughly the monotonic clock since the last check, so a
  laptop that slept for an hour does not trip it. The worker also exits the process on an uncaught
  error.
- If the main thread itself is blocked, the worker keeps ticking. If the worker is stuck, the
  watchdog restarts the process.

### 4.3 Install and migration

`cronbot install` writes **one** service:

- macOS: `com.cronbot.daemon` with `KeepAlive` and `RunAtLoad`;
- Linux: `cronbot.service` with `Restart=always`.

When it finds the piece-1 services (`com.cronbot.serve`/`com.cronbot.tick`, or
`cronbot-serve.service`/`cronbot-tick.{service,timer}`), it boots them out and removes them first.
`cronbot uninstall` removes the new one and any old ones. `doctor` checks that the daemon is loaded,
that its last tick started within 2 minutes, and that the watchdog hasn't fired recently.

Anything that keys on the old service labels needs updating. `docs/migrating-from-claude-reminders.md`
is updated to match. The user's private cutover and rollback scripts (outside this repo) check for
`com.cronbot.tick` to decide whether cronbot is live, so they must also accept `com.cronbot.daemon`.
That is a task in this piece's plan, done in the private repo (my call, from the review).

## 5. Signing in

- **The bearer token is unchanged** for the CLI and API clients.
- **`cronbot ui`** (new CLI command, using the token):
  - calls `POST /v1/ui/login-links` and receives a one-time code (32 random bytes, stored hashed,
    single use, valid for 10 minutes);
  - prints one link per configured host, `http://<host>:<port>/ui/login?code=…`, and a QR code in the
    terminal for the first non-loopback host;
  - with `--open`, opens the loopback link in the default browser.
- **Signing in is two steps.** `GET /ui/login?code=…` only shows a confirm page with a "Sign in on
  this device" button and never redeems the code, so a link prefetch or unfurl cannot use it up. The
  button submits `POST /ui/login` (a form with the `code` field), which requires a same-origin
  `Origin`. Only the POST checks and consumes the code, creates a session, and answers 302 to `/ui/`
  with the cookie `cronbot_session=<random secret>`, set with `HttpOnly`, `SameSite=Strict`,
  `Path=/` and `Max-Age` = 400 days. The secret is stored hashed; the session's public id (16 hex
  characters) is what URLs and the devices list carry.
  - `Secure` can't be set on plain HTTP. Private networks such as Tailscale encrypt the transport,
    and the docs say so.
  - A bad, used or expired code returns a small page saying to run `cronbot ui` again.
- **Sessions table** (a core migration): `id_hash`, `label` (from the user agent), `created_at`,
  `last_seen_at`, `revoked_at`.
  - `GET /v1/ui/sessions` lists sessions, marking the current one.
  - `DELETE /v1/ui/sessions/{id}` revokes one.
  - `cronbot ui --revoke-all` revokes every session.
- **The new request rule** replaces "refuse any `Origin`":
  - A request with a valid bearer token is accepted, as today. If it carries an `Origin`, that must
    equal the request's own scheme://host:port.
  - A request authenticated by the session cookie must carry an `Origin` equal to its own
    scheme://host:port, or no `Origin` on GET. A state-changing method must also send
    `X-Cronbot-UI: 1`, which a cross-site form cannot set.
  - Everything else is refused (401/403).
- `@cronbot/client` gains a cookie mode: no token, `credentials: 'same-origin'`, and the
  `X-Cronbot-UI` header.

## 6. API additions

All of these are defined in `@cronbot/protocol` and parsed in server tests.

- **`GET /v1/calendar?from=&to=`** (dates in the host tz, a range of at most 62 days) returns:
  - `occurrences`: each pending job's future fire instants in range, expanded server-side with core's
    `advance`/`resolve` and honouring `until` and `retry_due`. Each has `{ job_id, at, kind:
    'repeat'|'once'|'retry' }`.
  - `runs`: runs that started in range, `{ run, job_id, outcome }`.

  The calendar never computes a recurrence itself.
- **`POST /v1/jobs/preview`** (a create body) and **`POST /v1/jobs/{ref}/preview`** (an edit patch) return `{ next: [instant × 3], warnings }`
  without saving. It validates exactly like create/edit, so the form shows real errors and the real
  next runs.
- **Presets.** Create, edit and preview accept the first run either as a wall-clock time in the job's
  tz, as today, or as a named preset (`in-1h`, `in-3h`, `in-1w`, `next-9am`, `tomorrow-9am`, `next-monday-9am`). The server resolves the
  preset in the job's tz. The UI never turns a preset into a time itself (my call).
- **Run now consumes on one-off jobs.** The fire request gains `consume` (boolean). Over HTTP it
  defaults to **true**, as fire always consumed before and the compat route relies on that; the UI
  always sends it explicitly.
  - The UI sends `consume: true` for a one-off job, after a confirm saying "this replaces the
    scheduled run". A one-off that has been run is done.
  - For a repeating job it sends `consume: false`, so the series is unchanged.
  - "Run quietly" sends `{ quiet: true, consume: false }`: a test run that never consumes and isn't
    promoted.

  (My call, from the review: a one-off's Run now otherwise left the scheduled run in place and the
  job ran twice.)
- **`POST /v1/jobs/{ref}/snooze-next`** moves only the next occurrence (the user's decision). The body
  is `{ until }` (an instant) or `{ preset }` (`in-1h`, `in-3h`, `tomorrow-9am`, `in-1w`), resolved in the
  job's tz.
  - On a repeating job, core's new `snoozeOccurrence` advances the series past its next occurrence
    and sets `retry_due` to the new time. The job runs once then, and the series keeps its time.
  - On a one-off job it simply moves `due`.
  - An existing `retry_due` is replaced. If the new time falls after later occurrences of the series,
    the response carries a warning saying how many will run first, and the UI shows it.
  - The existing series-moving snooze (`cronbot snooze`, `POST /v1/jobs/{ref}/snooze`) is unchanged.
    To change a series' time permanently, the UI uses Edit.
- **`POST /v1/runs/{id}/dismiss`** sets the run's new `acknowledged_at`, removing it from "Waiting on
  you" (the user's decision; see Activity in §7).
- **`GET /v1/options`** also returns, per agent, the permission modes the user may choose (the
  agent's default and anything stricter, in strictness order) and the default agent.
- **`GET /v1/doctor`** returns the `cronbot doctor` checks as data, read-only. It must not create or
  migrate the database (piece 1 deferred minor F7).
- **`GET /v1/runs`** gains `job` and `outcome` filters and a `before` cursor for paging Activity and
  the history list.
- **`GET /v1/jobs/{ref}/runs`** gains `summary=1`, which returns the counts by outcome and the last
  30 outcomes for the history strip.

## 7. The web app (`apps/web`)

Quasar + Vue 3 + Vite + Pinia + vue-router. It depends only on `@cronbot/client` and
`@cronbot/protocol`, as the boundaries table already says. Light and dark follow the system setting.
It is phone-first; at ≥ 1024 px the list screens become master-detail, with the job opening on the
right.

**Data.** Pinia stores: `jobs`, `runs`, `calendar`, `options`, `session`. They poll every 15 s while
the tab is visible and refetch at once on focus. A request that fails with 401 sends the user to a
"sign in again: run `cronbot ui`" screen.

**Screens**

1. **Upcoming** (default, `/ui/`).
   - Jobs ordered by next fire, grouped Today / Tomorrow / This week / Later. `awaiting_approval`,
     done and failed jobs go in a collapsed "Not scheduled" group.
   - A row shows:
     - a kind icon (↻ repeating, 1 one-off);
     - the label, with the text as the subtitle;
     - the next fire time and a schedule summary ("every day, 7:30pm");
     - the last run's outcome chip;
     - the agent, when it isn't the default.
   - A + button opens Add.
2. **Job detail** (`/ui/jobs/:id`).
   - **Meta**: schedule, next run, agent and mode, folder, workspace, created from.
   - **Actions**:
     - Run now (fire, not quiet; on a one-off it consumes the scheduled run after a confirm, §6);
     - Snooze, which moves only the next run (presets 1h / 3h / tomorrow 9am / 1w, plus custom; §6);
     - Edit;
     - ⋯ menu: Run quietly, Mark done (confirm), Delete (confirm).
   - **History**:
     - a strip of the last 30 outcomes (quiet, needed you, snoozed, no report, degraded);
     - a "Needed you" group;
     - the latest quiet run;
     - "Show N more quiet runs".
   - Tapping a run expands its reason, summary, start and end, promoted time, and the session's resume
     command with a copy button.
3. **Add / Edit** (`/ui/jobs/new`, `/ui/jobs/:id/edit`). One scrolling form:
   - what to check;
   - context for a cold agent;
   - a Once / Repeats toggle;
   - preset chips ("In 1 hour", "Tomorrow 9am", "In 1 week", "Every day", "Every Monday");
   - the first run, as a date and time picker in the job's tz. If the browser's zone differs, the
     picker says which zone it is in. A preset chip sends the preset's name, not a computed time;
   - every N + unit (m/h/d/w/mo/y, at least 1h);
   - an optional until date;
   - a live preview of the next 3 runs from `/v1/jobs/preview`;
   - the folder, chosen from the trusted folders of the selected agent. An existing job's untrusted
     folder is shown with a warning;
   - the agent;
   - the permission mode, limited to the allowed list;
   - an "Advanced" section with workspace, label and tz.

   Server errors appear inline on the field they name. Saving a recurring job whose due changed shows
   the server's "re-phased" note.
4. **Calendar** (`/ui/calendar`).
   - The default view is **both**: a month grid on top and an agenda below. Tapping a day scrolls the
     agenda to it.
   - A toggle offers Both / Month / Agenda, remembered per device in `localStorage`.
   - Past days are coloured by run outcome. Future occurrences are coloured by kind
     (repeat / once / retry).
5. **Activity** (`/ui/activity`).
   - Pinned at the top: **Waiting on you** (the user's decision). A run is waiting when it was
     promoted or ended `needs_you`, it hasn't been dismissed, and its tab is not known to be closed.
     - Runs imported from claude-reminders (`legacy`) are never listed, so a cutover does not flood
       the list.
     - Each run has a Dismiss button (`POST /v1/runs/{id}/dismiss`, setting `acknowledged_at`).
     - Each tick checks the terminals of promoted runs that are still waiting and stamps a new
       `tab_closed_at` on any that are gone. Closing the tab in Herdr therefore clears the run within
       about a minute.
     - A run that never got a tab (a failed promotion) stays until dismissed.
     - Either way, the run stays in history as "needed you".
   - Below that, a feed of runs, newest first: outcome chip, job, reason, time.
   - Running hidden agents show as "running".
   - Filters by outcome and job, with paging.
6. **Settings** (`/ui/settings`). Devices (sessions, with revoke), Doctor (checks and last tick),
   Agents and trusted folders, and Config (read-only).

**Packaging.** `apps/web` builds to static files. The published `cronbot` package includes them, and
the CLI passes their directory to the server. `@cronbot/server` does not depend on `apps/web`. In
development, Vite's dev server proxies `/v1` and `/ui/login` to a running daemon.

## 8. Testing

- Server: auth-rule tests (bearer; cookie with same, foreign or absent Origin; the missing
  `X-Cronbot-UI` header on POST; revoked and expired sessions), the login-link lifecycle (single use,
  expiry, a hashed store), calendar expansion parity with `nextFire` across DST, preview equals
  create's validation, doctor not creating a DB, presets resolved in the job's tz across DST,
  `snoozeOccurrence` (the series keeps its time; a one-off moves; the warning when it lands after
  later occurrences), `consume` on fire, and the waiting rule (dismissed, tab closed, never promoted).
- Daemon: the tick runs in a worker; the watchdog exits when no tick starts for 3 minutes or one runs
  past 15, but not after a simulated sleep; the heartbeat is written; a manual `cronbot tick` and the daemon don't overlap; install
  migrates the piece-1 services (golden files).
- Web: Vitest for the stores (polling, the 401 path) and for key components (the form's preset chips
  and preview, the history grouping, the calendar toggle persistence). One end-to-end smoke test
  (builder's choice of Playwright or a scripted HTTP check) covers login link → cookie → list jobs →
  create a job.
- The boundaries and hygiene tests stay green, and `apps/web` gets its row checked.

## 9. Left to the builder

The component structure and file layout inside `apps/web`, the exact colours (Quasar defaults plus
outcome colours), the QR library, the Playwright-or-not choice, the pagination sizes, and how the
heartbeat table is migrated (a core migration). The new run columns `acknowledged_at` and
`tab_closed_at` are part of the same migration.
