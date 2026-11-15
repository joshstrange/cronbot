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

- **Upcoming** (`/ui/`) lists jobs by next run: Today, Tomorrow, This week,
  Later. Done, failed and awaiting-approval jobs sit in a collapsed "Not
  scheduled" group. Each row shows the label, the next run, a schedule summary
  and the last outcome. The + button adds a job.
- **Job detail** shows the schedule, agent, folder and workspace, the actions
  below, and the history: a strip of the last 30 outcomes, the runs that needed
  you, and the latest quiet runs. Tap a run to see its reason, summary, times and
  resume command.
- **Add / Edit** is one form. The first run is a date and time in the job's own
  time zone, or one of the chips: In 1 hour, Tomorrow 9am, In 1 week, Every day,
  Every Monday. A chip sends the preset's name to the server, which resolves it
  in the job's time zone; the browser never works out a due time. A live preview
  shows the next three runs. The folder is chosen from the agent's trusted
  folders, and the permission mode can only be as strict as the agent's
  configured mode, or stricter.
- **Calendar** shows a month grid with an agenda below it (or either alone).
  Past days are coloured by run outcome, future ones by kind (repeat, once,
  retry).
- **Activity** has **Waiting on you** pinned at the top, then a feed of runs,
  newest first, with filters by outcome and job.
- **Settings** lists signed-in devices, the doctor checks and last tick, the
  agents and their trusted folders, and the config, read-only.

Times shown are in the browser's zone, and are the instants the server sent.

## Run now, Run quietly, Snooze

- **Run now** starts the job at once with its tab visible. On a one-off job it
  asks first, because it replaces the scheduled run: the job counts as run and
  is done. On a repeating job it is a test run and the series is unchanged.
- **Run quietly** (in the menu) starts a hidden test run that is never promoted
  and never changes the job.
- **Snooze** moves **one run**, not the series. Presets are 1 hour, 3 hours,
  tomorrow 9am and 1 week, or a custom time. A repeating job runs once at the new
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
- Runs imported from claude-reminders are never listed here, so a cutover does
  not flood the page.
