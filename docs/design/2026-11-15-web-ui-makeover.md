# Web UI makeover

The first web UI (docs/design/2026-11-14-web-ui-design.md) works, but it reads
as a first pass: the Upcoming tab stays highlighted on every page, the list and
the job detail share one scroll, raw Herdr identifiers are the headline of run
rows, link-blue job names disappear on the dark theme, the calendar is rows of
unnamed coloured bars, and every screen is a stack of default Quasar widgets.
This makeover rebuilds the screens on one design foundation. The behaviour,
the data stores, the API client and the server stay as they are.

## Intent

cronbot is checked from a phone over Tailscale, and sometimes from a laptop
browser. A visit is short: what runs next, does anything need me, run or
snooze this one, add a reminder. The UI should answer the first two questions
before you touch anything, and the rest within one tap.

**Goals**

- Every known UI bug fixed: the active-tab highlight, shared scrolling between
  panes, unreadable links, raw identifiers as text.
- One visual system (tokens, type, spacing, components) used by every screen,
  in light and dark.
- Phone first, with a real two-pane layout from 1024 px.
- Runs read as sentences a person understands, not as fields.

**Non-goals**

- No server, protocol, client or store API changes. Stores may gain getters a
  screen needs, computed from data they already load.
- No new features beyond the small ones listed here (list filter, waiting
  count in the navigation, daemon status in the navigation).

**Anti-goals** (failure even if it works)

- Any page where two areas scroll together when only one should.
- Raw `space=… tab=… terminal=…` text anywhere outside a details disclosure.
- A screen that still looks like stock Quasar (default blue toolbar, default
  chips, `text-h6` titles).

## Approaches considered

1. **Restyle in place**: keep each page's markup, add a theme. Cheapest, but
   the bugs are in the structure (layout, routing, scroll containers), so it
   leaves the worst problems.
2. **Rebuild the view layer on a shared foundation** (chosen): one task builds
   the tokens, the app shell, the two-pane layout and the shared components;
   then each screen is rebuilt on them in parallel. Stores, API and tests of
   behaviour carry over.
3. **Replace Quasar** with a hand-rolled component set or another kit. Throws
   away working dialogs, menus, form controls and their tests for no gain the
   person would notice.

## Visual direction

The subject is a timetable: things that will happen at a time, and what
happened when they did. The one bold element is **time**: in every list, the
time sits in its own left column in large tabular figures, like a departures
board, and everything else stays quiet.

### Tokens

All colour comes from CSS custom properties defined once in
`apps/web/src/css/app.scss`, with a light set on `:root` and a dark set under
`body.body--dark` (Quasar's dark class). Quasar's brand variables point at the
same values so its components match.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--cb-bg` | `#F5F6F8` | `#0F1318` | page background |
| `--cb-surface` | `#FFFFFF` | `#171C23` | panes, sheets, dialogs |
| `--cb-raised` | `#EEF0F3` | `#1F2630` | hover, selected row, inputs |
| `--cb-line` | `#DFE2E7` | `#2A323D` | hairlines between rows and panes |
| `--cb-text` | `#18202B` | `#E7EAEF` | body text |
| `--cb-muted` | `#5D6776` | `#97A1AF` | secondary text, captions |
| `--cb-accent` | `#2B54D6` | `#86A2FF` | primary actions, active nav, links |
| `--cb-attention` | `#B86E00` | `#F0B444` | needs you, waiting, warnings |
| `--cb-quiet` | `#2F7D55` | `#6CC79A` | quiet (nothing to report) |
| `--cb-danger` | `#BE3A2B` | `#F07A6A` | failed, degraded, no report, delete |
| `--cb-neutral` | `#6B7584` | `#8D97A5` | skipped, snoozed, imported |

Each status colour also has a tint for backgrounds: `--cb-<name>-tint`, the
colour at 12% opacity on the surface. Status is never colour alone: every
status chip carries its word.

Radius: 10 px for sheets and dialogs, 8 px for inputs and buttons, 999 px for
chips. Shadows only on things that float (menus, dialogs, the phone FAB);
panes and lists use hairlines.

### Type

One family, **Public Sans** (variable), bundled with the app through
`@fontsource-variable/public-sans`, so the UI makes no request outside the
daemon. Times and dates use `font-variant-numeric: tabular-nums`.

| Role | Size / line | Weight |
|---|---|---|
| Page title | 24 / 30 | 650 |
| Section title | 15 / 22 | 600 |
| Time column | 17 / 22, tabular | 600 |
| Body | 15 / 22 | 400 |
| Row title | 15 / 20 | 550 |
| Caption | 13 / 18 | 400, `--cb-muted` |

Sentence case everywhere. No all-caps labels, no labels above headings, no
middle-dot strings: two facts are written as a sentence or as two lines.

### Motion

Only in answer to an action: a pane or sheet sliding in, a row collapsing when
it is dismissed. Respect `prefers-reduced-motion`.

## App shell

```
Phone (< 1024 px)                       Wide (>= 1024 px)
+---------------------------+          +----------+-------------+------------------+
| Upcoming              [+] |          | cronbot  | Upcoming [+]| episode-health   |
|                           |          |          |-------------|                  |
| 2 runs are waiting on you>|          | Upcoming | 7:30 pm  ep…|  (detail pane,   |
| Today                     |          | Activity2| 9:00 am  lo…|   own scroll)    |
| 7:30 pm  episode-health   |          | Calendar |   (list,    |                  |
|          Episode Health…  |          | Settings |  own scroll)|                  |
| Tomorrow                  |          |          |             |                  |
| 9:00 am  louisville-pizza |          | ● ticking|             |                  |
+---------------------------+          +----------+-------------+------------------+
| Upcoming Activity Cal Set |
+---------------------------+
```

- **Destinations**: Upcoming, Activity, Calendar, Settings. Settings moves from
  the header gear into the navigation.
- **Active state** is decided by route name, not by path prefix: Upcoming is
  active for `upcoming` and `job`; Activity for `activity` and `activity-job`;
  Calendar for `calendar`; Settings for `settings`. `job-new` and `job-edit`
  highlight nothing. This fixes the bug where `/` matched every page.
- **Activity shows the waiting count** as a badge when it is above zero. The
  shell polls the waiting list with the same interval as the pages.
- **Wide**: a 232 px left rail (wordmark, the four destinations, and at the
  bottom the daemon status: a dot and "Ticking" with the time of the last tick,
  or "Not ticking" in `--cb-danger` when the heartbeat is older than 3 minutes;
  it comes from the doctor endpoint Settings already uses). No top toolbar.
- **Phone**: a bottom bar with the four destinations, padded for
  `env(safe-area-inset-bottom)`. No top toolbar: each page has its own header.
- **Viewport**: the shell is exactly `100dvh` tall and never scrolls itself.
  On phones the page area is the one scroll container. On wide screens each
  pane is its own scroll container.

## Shared components

All in `apps/web/src/components/ui/` unless noted.

- **`PageHeader`**: title, optional subtitle, actions slot. On phones it is
  sticky at the top of the scroll container. Props: `title`, `back` (a route
  location; renders a back arrow on phones, a close button inside a wide
  detail pane).
- **`MasterDetail`**: two slots, `list` and `detail`, and a `detailOpen`
  boolean. Wide: list pane fixed at 400 px and the detail pane filling the
  rest, each scrolling independently; with no detail open the detail pane
  shows an empty state ("Choose a job to see its schedule and runs"). Phone:
  only one is shown; the list stays mounted (hidden) so its scroll position
  survives opening and closing a job.
- **`StatusChip`** (replaces `OutcomeChip`): a pill with the status word, tint
  background and status-colour text. Takes a run state, plus `legacy`.
- **`EmptyState`**: an icon, one sentence, an optional action.
- **`TimeCell`**: the left time column: the time in the time-column style and,
  under it in caption style, the day when it is not today.
- **`RunRow`**: one run, see Runs below. Expands in place to its details.

## Runs: words, not fields

`apps/web/src/runs.ts` (pure, unit tested) exports
`describeRun(run: Run): { title: string; detail: string | null; status: RunState | 'imported' }`.

- The title is the run's `summary` when it has one, else a sentence for its
  state: needs you "Needed you", nothing "Nothing to report", snoozed
  "Snoozed", no report "Ended without reporting", skipped "Skipped",
  degraded "Couldn't open a tab", failed "Failed", running "Running".
- The detail is the `reason` when it is prose. A reason made only of
  `key=value` tokens (for example `space=… tab=… terminal=…`) is machine
  output: it is never the detail and appears only under "Technical details"
  in the expanded row, with the run's terminal and session ids.
- A legacy run (imported from claude-reminders) has status `imported`, title
  "Opened a tab", and the chip "imported" in `--cb-neutral`. claude-reminders
  opened a tab for every run, so its runs say nothing about whether the job
  needed you, and they never take the attention colour.

The expanded row keeps everything RunItem shows today (reason, summary,
started, ended, promoted, resume command with copy) in a two-column
definition list.

## Screens

Behaviour of every screen is as docs/web-ui.md describes; only presentation
and the listed fixes change.

### Upcoming

- Header: "Upcoming", and an "Add job" action (a `+` icon button on phones,
  a labelled button on wide). The floating action button goes away.
- A filter field under the header ("Filter jobs") narrows the list by label
  and text as you type, client side.
- When anything is waiting, an attention banner above the list: "1 run is
  waiting on you" / "N runs are waiting on you", linking to Activity.
- Day groups (Today, Tomorrow, This week, Later) as sticky section headers
  inside the list's scroll container. "Not scheduled (N)" stays collapsed at
  the bottom.
- Row: `TimeCell` (time of the next run), then the label (row title) and one
  line of the job text (caption, one line, ellipsis); a repeat icon after the
  label for repeating jobs; on the right the last outcome as a small status
  dot with an accessible label (not a chip). The selected job's row uses
  `--cb-raised` on wide screens.

### Job detail

- Header: the label; back (phone) or close (wide).
- The job text as body copy.
- One schedule sentence: "Runs every day at 7:30 pm. Next run today at
  7:30 pm." or "Runs once, today at 7:30 pm." or for a job that will not run
  "Done. It won't run again." (built from fields the page already has).
- Actions: Run now (filled accent), Snooze, Edit (outlined), and a menu with
  Run quietly, Mark done, Delete (Delete in `--cb-danger`). On phones the
  actions row wraps to full-width buttons.
- Details: agent and mode, folder (path shortened from the left with the full
  path in a tooltip), workspace, time zone, created. A two-column definition
  list, not a `q-list`.
- History: the outcome strip (30 cells, tinted by status, legacy cells
  neutral), then runs as `RunRow`s grouped as today (needed you, quiet,
  other), with "Show N more quiet runs" and "Load older runs".
- Dialogs (snooze, confirm) use the shared dialog style: surface, 10 px
  radius, title, body, right-aligned actions.

### Activity

- Header: "Activity".
- **Waiting on you** first, as rows with the job label (row title in
  `--cb-text`, not a link colour), the run's described title, when, and a
  Dismiss button. Dismissing collapses the row. Empty: "Nothing is waiting on
  you."
- **Running now** when any run is running.
- **History** feed: a filter bar (outcome as toggle chips, job as a select),
  then `RunRow`s with the job label added above the title. Tapping the job
  label opens the job in the detail pane (wide) or page (phone); tapping the
  row expands it. "Load more" at the end.
- Master-detail through `MasterDetail`, as Upcoming.

### Calendar

- Header: "Calendar", the month name with previous and next, a "Today"
  button, and a segmented control: Month / Agenda. Phones default to Agenda,
  wide screens to Month. "Both" goes away.
- Month (wide): a 7-column grid; each day shows up to three entries as text
  ("7:30 pm episode-health", truncated), status-tinted, then "+N more";
  past entries tinted by outcome, future ones by kind. Selecting a day shows
  that day's entries in a side list.
- Month on phones (if chosen): days show up to four status dots; tapping a
  day opens that day's agenda below the grid.
- Agenda: day sections with sticky headers ("Today", "Tomorrow", then
  "Monday 23 November"), rows with `TimeCell`, label and status chip for past
  runs. Opens scrolled to today.
- Tapping an entry opens the job.

### Add / Edit

- Header: "New job" or "Edit job", with back.
- One column, max 640 px, in sections with section titles: "What" (label,
  what to check, context), "When" (preset chips, date and time, time zone,
  repeat every / unit / until), "Where" (agent, folder, workspace), and
  "Advanced" (permission mode) collapsed.
- The next-runs preview sits under "When" as a quiet panel with
  `TimeCell`-style rows.
- A sticky footer bar with Cancel and Save (Save filled accent, disabled with
  a reason while invalid), padded for the safe area on phones.
- Validation messages under the field they belong to, in plain words.

### Settings

- Header: "Settings".
- Sections: "Daemon" (status, last tick, doctor checks as rows with a pass /
  warn / fail icon and the message), "Devices" (this device marked, Revoke
  per device), "Agents and folders", "Config" (read-only, collapsed by
  default, monospace allowed here only since it is config text).
- Sign-in page (`/signed-out`): the same tokens, centred card, the
  instruction to run `cronbot ui`.

## Quality floor

- Tap targets at least 44 px. Visible keyboard focus (2 px accent outline).
- Light and dark both checked; contrast of text on surface at least 4.5:1.
- No horizontal page scroll at 360 px.
- Toasts appear above the bottom bar on phones and bottom-right on wide.
- Loading: skeleton rows in lists on first load, never a blank pane.
- Errors: a banner at the top of the pane saying what failed and a Retry.

## Testing

- Existing behaviour tests (vitest + @vue/test-utils) keep their behavioural
  assertions; selectors may change with the markup. No behaviour test is
  deleted without its behaviour being re-asserted elsewhere.
- New unit tests: `describeRun`, the nav active-state rule, the waiting
  badge, `MasterDetail` showing one pane on phones and both on wide, the
  Upcoming filter, the schedule sentence.
- Visual check after integration in a real browser at 390 px and 1440 px, in
  light and dark.

## Left to the builder

Icon choice within `material-icons` / `material-symbols-outlined`, exact
spacing within an 4 px grid, skeleton shapes, and the empty-state icons.
