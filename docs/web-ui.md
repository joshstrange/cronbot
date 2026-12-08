# The web UI

cronbot has a web UI for the things you do from a phone or a second screen:
see what is coming, run or snooze a job, add one, and find the runs that are
waiting on you. It is served by the daemon on the same port as the API, at
`/ui/`. Opening `/` redirects there.

There is no TLS. Use it on your own machine or on a private network that
encrypts the transport (Tailscale, a VPN), never on the open internet.

## Signing in

The web UI has its own sign-in, separate from the bearer token the CLI uses.

```bash
cronbot ui              # print a single-use link per configured host, plus a QR code
cronbot ui --open       # also open the loopback link in this computer's browser
cronbot ui --revoke-all # sign out every browser; no link is made
```

`cronbot ui` prints one link per entry in `serve.hosts` and a QR code for the
first host that is not loopback, so you can scan it with a phone. A link:

- is valid for 10 minutes and works once;
- opens a page with a **Sign in on this device** button. Opening the link does
  not sign you in by itself, so a browser that merely prefetches the link, or a
  chat app that unfurls it, cannot use up the code. Pressing the button submits
  the code and signs that browser in;
- sets a cookie, `cronbot_session`, that lasts 400 days and is `HttpOnly` and
  `SameSite=Strict`.

An expired or used link shows a page telling you to run `cronbot ui` again.
Signed-in browsers are listed under Settings, Devices, where each can be
revoked. `cronbot ui --revoke-all` revokes all of them.

### Why the cookie is not `Secure`

The daemon speaks plain HTTP, and a browser does not store a `Secure` cookie
from an `http://` page. The cookie is `HttpOnly` and `SameSite=Strict`, every
change must also carry an `X-Cronbot-UI: 1` header and an `Origin` matching the
address it was sent to, and the transport is protected by the private network
you reach it over. That is why this is for private networks only.

## From a phone over Tailscale

1. Find the machine's tailnet address (`tailscale ip -4`).
2. Add it to `serve.hosts` in `config.toml`, keeping loopback:

   ```toml
   [serve]
   port = 7477
   hosts = ["127.0.0.1", "<tailnet-ip>"]
   ```

3. Restart the daemon (`cronbot install` again, or restart the service).
4. Run `cronbot ui`, scan the QR code, or open
   `http://<tailnet-ip>:7477/ui/login?code=...` on the phone, then press the
   sign-in button.
5. After that, open `http://<tailnet-ip>:7477/ui/` directly. Bookmark it.

**An HTTPS reverse proxy such as `tailscale serve` will not work.** The browser
sends an `https://` `Origin`, which does not match the daemon's own
`http://<tailnet-ip>:7477`, so signing in and saving both fail with 403. Open the
plain `http://` address instead.

## Screens

On a wide screen (1024 px and up) a left rail holds the four destinations,
Upcoming, Activity, Calendar and Settings, and at its foot the daemon status:
"Ticking" or "Not ticking" with when it last ticked. It reads "Not ticking" when
the last tick, start or finish, is more than three minutes old. On a phone the
same four destinations sit in a bottom bar. Lists and their detail share the
screen on wide displays (a job opened from the Calendar is a full page, not
master-detail), each scrolling on its own; on a phone one is shown at a
time and the list keeps its place when you come back to it.

- **Upcoming** (`/ui/`) lists jobs by next run: Today, Tomorrow, This week,
  Later. Done, failed and awaiting-approval jobs sit in a collapsed "Not
  scheduled" group. Each row shows the time of the next run, the label, one line
  of the job text, a repeat icon for repeating jobs, and the last outcome as a
  small dot. A pending job the server cannot schedule shows "Can't schedule" and
  the reason in place of a time. A "Filter jobs" field under the header narrows
  the list as you type; while a filter is set, the "Not scheduled" group stays
  open and its toggle is disabled. When runs are waiting on you, a banner above the list says
  how many and links to Activity. "Ask" and "Add job" are in the header.
- **Ask** (`/ui/ask`) is one text box: say what to follow up on and when, and
  Send. An agent turns it into a job (see
  [how-runs-work.md](how-runs-work.md#asks)) and the page says so, with a link
  to watch the ask's run. If the agent has a question, its tab opens in Herdr.
  The Add form links here, and here links back to the form.
- **Job detail** shows the job text, one sentence about the schedule ("Runs
  every day at 7:30pm. Next run today at 7:30pm."), the actions below, the
  agent, folder and workspace, and the history: a strip of the last 30
  outcomes, the runs that needed you, and the latest quiet runs. Tap a run to
  expand it.
- **Add / Edit** is one form in sections: What, When, Where, and a collapsed
  Advanced. The first run is a date and time in the job's own time zone, or one
  of the chips: In 1 hour, Tomorrow at 9am, In 1 week, Every day, Every Monday. A
  chip sends the preset's name to the server, which resolves it in the job's
  time zone; the browser never works out a due time. A live preview shows the
  next three runs. The folder is chosen from the agent's trusted folders, and
  the permission mode can only be as strict as the agent's configured mode, or
  stricter.
- **Calendar** has a Month and an Agenda view, chosen with a switch in the
  header. Phones open on Agenda and wide screens on Month. The month grid shows
  each day's entries as text, with "+N more", and selecting a day lists its
  entries beside the grid (below it on a phone). The agenda groups entries by
  day and opens at today. Past entries are coloured by run outcome, future ones
  by kind (repeat, once, retry). Tapping an entry opens the job at `/ui/calendar/jobs/<id>`, and Back returns to the Calendar.
- **Activity** has **Waiting on you** pinned at the top, then **Running now**
  when something is running, then a history of runs, newest first, with filters
  by outcome and job. The Activity item in the navigation shows how many runs
  are waiting.
- **Settings** has four sections: Daemon (whether it is ticking, the last tick,
  and each doctor check with a pass, warning or fail icon and its message),
  Devices (this device is marked, and each device can be revoked), Agents and
  folders, and Config, which is read-only and collapsed until opened.
- **Signed out** (`/ui/signed-out`) is a card that tells you to run
  `cronbot ui` and open the link it prints.

### Runs in words

A run is described in plain words, not fields. Its title is the summary the
agent reported or, without one, a phrase for what happened: "Needed you",
"Nothing to report", "Snoozed", "Ended without reporting", "Skipped", "Couldn't
open a tab", "Failed" or "Running". The line under it is the reason, when it is
a sentence. Machine output such as `space=... tab=... terminal=...` is never
shown there: it appears only under "Technical details" when you expand a run,
together with the terminal and session ids. An expanded run also shows the
summary, when it started and ended, when it was promoted, and the resume command
with a copy button.

### A run's conversation

An expanded run shows a **Conversation** link when the run has a Claude
session. The link does not check the session file: when it is gone or cannot be
read, the page says so. It opens `/ui/runs/<id>/conversation`, a page of its
own, and Back returns to where you came from (Activity when you opened the link
directly).

The page shows the job's name, the run's time and outcome, then the thread: the
brief the agent was given (collapsed), the agent's messages as prose, each
command or file action as a one-line step you can open to see its input and
output, and the closing write-up last. Output is cut at 16,384 characters and
says so. Agent text is Markdown; raw HTML is shown as text and links open in a
new tab.

When the agent has not finished its turn, the thread ends with a Refresh
button: beside "Still running" while the run is open (running, or shown and
waiting on you), and beside "The conversation ends here" once it has ended (a
quiet run's agent may still be finishing its turn before its terminal closes).

The page can be empty, and then it says why instead of showing a thread: the
run has no Claude session (it was skipped, or ended before its agent started), it ran under
Codex (not shown yet), or Claude's session file is gone. A transcript that
cannot be read gives the same kind of reason, never an error page.

Times shown are in the browser's zone, and are the instants the server sent.

## Run now, Run quietly, Snooze

- **Run now** starts the job at once with its tab visible. On a one-off job it
  asks first, because it replaces the scheduled run: the job counts as run and
  is done. On a repeating job it is a test run and the series is unchanged.
- **Run quietly** (in the menu) starts a hidden test run that is never promoted
  and never changes the job.
- **Snooze** moves **one run**, not the series. Presets are 1 hour, 3 hours,
  tomorrow at 9am and 1 week, or a custom time. A repeating job runs once at the new
  time and then carries on at its usual times; if the new time is after later
  runs of the series, the UI warns how many will go first. To change a series
  for good, use Edit. (`cronbot snooze` on the command line moves the whole
  series.)

## Waiting on you

The runs that need you: promoted runs, or runs that ended `needs-you`, that you
have not dismissed and whose tab is not known to be closed.

- **Dismiss** removes a run from the list. It stays in history as "needed you".
- Each tick checks the terminals of waiting runs, so closing the tab in Herdr
  clears the run within about a minute.
- A run that never got a tab (a promotion that failed) stays until you dismiss
  it.
