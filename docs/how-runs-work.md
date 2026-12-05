# How runs work

## Launch, hidden

Every minute, the daemon's tick (a worker thread inside `cronbot daemon`; the same
work `cronbot tick` does by hand) looks for due jobs. For each one (at most 3 per
tick, and at most 6 hidden runs at once) it:

1. records a run and writes a **brief**: the job's text and context, plus what
   to do at the end;
2. starts the job's agent in a Herdr terminal that carries cronbot's own labels
   but **not** the labels that make Herdr show it as a tab, so the window never
   sees it;
3. sends no notification.

The agent has `CRONBOT_RUN` set to its run id, and the dispatcher's own
`CRONBOT_STATE_DIR` and `CRONBOT_CONFIG_DIR`, so its reports reach the right
server. The agent program is resolved to an absolute path first; one that
cannot be found degrades the job instead of launching.

The terminal is started through hc's API (`terminal.run` over `hc connect`),
which takes those variables as an `env` map, and not with `hc run`, which can't
set the environment. The agent is the program the terminal starts. Herdr
decides which agent a terminal runs from the program it starts, so wrapping it
as `/usr/bin/env K=V claude` would show up as "env" and never appear in
Herdr's Agents list, even after promotion.

If `terminal.run` times out or answers garbled after the terminal did start, the
dispatcher finds that terminal by its run label and carries on with it. If
nothing started, the job is deferred to the next tick and no run is recorded.

## The agent ends its run

```
cronbot report needs-you --summary "..."                  # before asking the user anything
cronbot report nothing  --reason "no new email since Tue"
cronbot report snooze 1d --reason "PR still in review"
```

- **nothing**: recorded. The terminal stays open until the agent's turn ends (its
  Stop hook), then closes; if that never arrives, the first tick after 5 minutes
  closes it. The close stays pending until hc confirms the terminal gone, so a
  failed kill (or a restart) is retried by the next tick. Meanwhile the tab is
  relabelled `<label>#closing`, so a launch of the same job is not skipped as
  "tab already open". A one-off becomes done; a recurring job simply waits for
  its next occurrence.
- **snooze D**: recorded, terminal closed the same way. A one-off has its due
  time moved to now plus D. A recurring job gets a retry at now plus D and its
  series is untouched. If the retry would land at or after the next regular
  occurrence it is dropped, and the reason says so.
- **needs-you**: the run will be promoted (below), but not yet. The agent
  reports before it writes its summary or asks its questions, so the
  promotion, tab and notification are held until the agent is actually
  waiting on you: its turn ends (Stop hook, or Codex's `notify`), it calls
  AskUserQuestion, or it hits a permission prompt. That way the tab opens with
  the question already on it. If no such signal comes, the first tick at
  least **2 minutes** after the report shows it anyway. A held run that then
  reports `nothing` or `snooze` was never shown, so it closes quietly like any
  other quiet run.

While a quiet report's close is pending, a further explicit report on that run
is refused ("run X already reported nothing; a run reports once").

After promotion the agent may report again (for example `snooze` after you
answer) to record the final outcome. That updates the record but never closes
the terminal.

### The report mailbox

`cronbot report` normally posts to the server. When the server cannot be
reached at all (it is down, or the agent's sandbox blocks the loopback port),
the CLI instead writes the exact request it would have sent into the state
directory's `inbox/`, as one file `<run>-<epoch ms>-<6 hex>.json`, prints
`server unreachable; report queued in the mailbox (<file>)` and exits 0. The
file is written to a dotfile first and renamed into place, so it is never read
half written. A server that answers and refuses (a 4xx or 5xx) is not mailed:
that error stands. If the mailbox cannot be written either, both errors are
printed and the command fails.

`cronbot daemon` drains the mailbox when it starts and every 2 seconds, and
every `cronbot tick` drains it first, before the timeout backstop, so mailed
reports land even while the server is down. A drain applies each report exactly
as the HTTP route does (closing or showing the terminal), then deletes the file.
A file that is not a valid report, or whose run does not exist, moves to
`inbox/failed/` with a `.error.txt` beside it saying why; it is never retried
and never silently dropped. Each file is claimed by a rename before it is
applied, so concurrent drains apply it once. A claim still there after 10
minutes (its drain died, or got stuck) is taken over by the next drain.

The turn-end signal (`report --if-unreported`) can reach the server over HTTP
while the agent's own report is still waiting in the mailbox. The server drains
the mailbox before it applies that signal, so a mailed `nothing` still closes
the run quietly instead of the signal showing it.

The mailbox carries only run reports, and a report acts only on its own run, so
it cannot be used to get round the rule that an agent may not move its own job.
The `inbox/` directory is mode 0700. Anything able to write your state
directory can submit run reports this way; that is the same trust as the
server's token file, which lives there too.

## Promotion

Promoting a run makes it visible: cronbot adds the labels Herdr needs to show a
tab, waits for the window to adopt the terminal, names the tab
`<prefix><label>`, and sends a notification that focuses the tab when clicked.

- A promotion that cannot happen yet because the Herdr window is closed is
  deferred and retried each tick, up to 30 times, then degrades.
- At most 20 promoted tabs per space. A promotion into a full space waits,
  with no limit: the hidden agent stays alive, a needs-you run is listed in
  "Waiting on you", and the first tick after a tab closes shows it.
- A run waiting to be shown whose terminal is gone (Herdr restarted, the
  machine rebooted) degrades once, since there is nothing left to show.
- To **degrade** is to run your `push_command`, show a desktop notification and
  insert an entry in your `notes_file`, whichever are configured (see
  [configuration.md](configuration.md)). It happens once per run. The hidden
  terminal is closed, but when the agent had started the notice includes its
  resume command (`cd <dir> && claude --resume <id>`, or `codex resume <id>`
  once Codex has reported its session id), so the session is not lost.
- Only one process promotes a run: the server (on the agent's turn-end or
  waiting signal after a `needs-you`) and the tick never both show it.
- Closing a promoted tab is not an outcome. The run keeps its state. It does
  stop the run being "waiting on you" (below).

### Waiting on you

The web UI's Activity page pins the runs that need you: promoted runs, or runs
that ended `needs-you`, that you have not dismissed and whose tab is not known
to be closed. **Dismiss** (`POST /v1/runs/<id>/dismiss`) removes a run from the
list for good; it stays in history as "needed you". Each tick checks the
terminals of waiting runs and stamps the ones that are gone as tab-closed, so
closing the tab in Herdr clears the run within about a minute. A run that never
got a tab stays until dismissed. See [web-ui.md](web-ui.md).

## Anything that is not a clear "nothing" gets promoted

The default is to show you. Only an explicit `nothing` or `snooze` stays quiet.

- **Stops without reporting.** The agent's stop signal runs
  `cronbot report --if-unreported`. If the run is still running it is promoted,
  with a reason noting it did not report.
- **Pauses on its own background work.** Claude Code can end a turn while a
  background command, Monitor, async agent or workflow it started is still
  running, and wakes the agent again when that work ends. A Stop (or idle
  notice) like that, before the run has reported, is not the agent done: the
  report is ignored (logged as "the agent is not done, N background tasks
  still running") and the run stays hidden. Its next stop decides, or the
  30-minute backstop below. cronbot reads this from the session's transcript;
  one it cannot read leaves the signal to promote as usual. A permission
  prompt or a question still shows the run at once. The brief also asks the
  agent to wait in the foreground where it can.
- **Waits on input without reporting.** Where the agent has a waiting signal,
  it does the same.
- **Hangs or crashes.** Each tick promotes any run still running after
  **30 minutes** and marks it `no_report`. If its terminal is gone it degrades
  instead, since there is nothing to show.

An agent cannot move its own series: while its run has not been promoted, an
HTTP request carrying its `CRONBOT_RUN` is refused for `snooze`, `edit`, `done`
and `rm` on that job. Once promoted these are allowed, because you may say "move
this to Thursdays".

## Per-agent signals, and what cannot be caught

| Signal                        | Claude Code                         | Codex    |
| ----------------------------- | ----------------------------------- | -------- |
| Stopped without reporting     | `Stop` hook                         | `notify` |
| Waiting for input or approval | `Notification` hook                 | **none** |
| Asking you a question         | `PreToolUse` hook (AskUserQuestion) | **none** |

The same signals show a run held after `needs-you`. A signal on a run that
never reported promotes it as "agent stopped without reporting". On a held run
it just shows the run, and the agent's own summary stands.

Three limits worth knowing, all specific to Codex:

- **Codex hooks passed with `-c` never fire.** Codex only runs hooks from
  entries it trusts, and that trust lives in your own Codex config, which
  cronbot never writes. cronbot therefore uses Codex's `notify` setting for the
  turn-finished signal.
- **Codex has no waiting-for-approval signal.** A Codex run stuck on a
  permission prompt, in `read-only` or `ask` mode, is only caught by the
  30-minute backstop. In the auto modes the agent is told to `report needs-you`
  when an action is blocked, which is the main defence.
- **Codex's sandbox cannot reach the server.** The workspace-write sandbox
  (`ask` and `approve-for-me`) blocks the loopback connection, so cronbot
  launches those runs with `--add-dir <state>/inbox` and their reports arrive
  through the mailbox (above). `read-only` can write nowhere, so a `read-only`
  Codex job **cannot report quietly**: every run reaches you through its
  `notify` stop signal (or the backstop) as one that did not report. A job that
  should be able to stay quiet needs `ask` or a looser mode. `bypass` has no
  sandbox and reports over HTTP.
- **Codex filters the environment its shell commands see.** cronbot sets its
  variables (`CRONBOT_RUN`, `CRONBOT_STATE_DIR`, ...) through
  `shell_environment_policy.set`, so your own `inherit` setting doesn't hide them.

## Asks

An **ask** is a request in plain words, sent with `cronbot ask`, the web UI's
Ask page or `POST /v1/ask`:

```bash
curl -X POST http://127.0.0.1:7477/v1/ask \
  -H "Authorization: Bearer $(cat ~/.local/state/cronbot/serve.token)" \
  -H 'Content-Type: application/json' \
  -d '{"text": "check whether the nightly build went green, tomorrow at 9"}'
```

The server makes a one-off job of kind `ask` and fires it at once, hidden (a
`cronbot fire --consume --quiet`). It is also due two minutes later, so a tick
runs it if that fire never started. Its run is like any other, but its brief is
different: the agent is told to **schedule** the request, not to do it. It reads
the cronbot skill, resolves the time against now, picks the folder from the
ones its agent trusts (listed in the brief, most recent first), takes a short
look at what the request names to write the context, and runs `cronbot add`.
It ends with `report nothing --reason "Scheduled <label> for <when> (<id>)"`, so
a clear request never bothers you. When a guess could schedule the wrong thing
(which project, what to check, a time with readings far apart), it reports
`needs-you` and asks, and its tab opens in Herdr like any run that needs you.

- **Where it starts.** The `cwd` the request carries (`cronbot ask` sends the
  current directory), else `ask.cwd` from the config, `~` by default. The agent
  must trust that folder: an ask to an untrusted one is refused at once, with no
  job made, since nobody is there to answer the trust prompt.
- **Codex.** An ask's agent has to reach the server to run `cronbot add`, which
  Codex's sandbox blocks. An ask to Codex in any mode but `bypass` is refused;
  send `agent: "claude"`.
- **Which job came from which ask.** A job created by an agent inside a run
  records that run as `origin.run`, taken from the request's `X-Cronbot-Run`
  header, never from the body.

## Manual firing and recurrence

- `cronbot fire <id>` (and the UI's Run now) promotes at launch: the tab appears immediately, because
  you are usually testing or want it now. If the window is closed, later ticks
  keep trying to show it. `--quiet` launches it hidden like a scheduled run.
- Without `--consume` a fire is a **test run**: whatever its outcome
  (`needs-you`, `nothing`, `snooze`, no report, a promotion that gave up), the
  job is left exactly as it was. The run is recorded with `consume` off.
- `--consume` counts the fire as the job's dispatch: it re-arms or finishes the
  job, and the run's outcome applies to the job as a scheduled run's would.
- A recurring series advances **at dispatch**, from the original due time (never
  from now), whatever the run's outcome.
- The **pile-up guard** skips a job whose previous occurrence still has an open
  run, hidden runs included, so a slow job never stacks up. Recurring tab names
  carry the date of the occurrence.

## Other limits

Done jobs are kept for 90 days, briefs for 30; the log keeps its last 2000 lines.

## Herdr on Linux

cronbot's dispatch depends on Herdr's terminal tooling (`hc`). That it behaves
the same on Linux as on macOS is **unverified**. Everything else (the store, the
API, the CLI, systemd units, notifications) is covered by the test suite on
Linux with stubs, but launching a real agent into a real Herdr on Linux has not
been confirmed. Treat Linux dispatch as experimental.

## Verified on

Manual end-to-end run on 2026-11-14 on macOS with herdr-core 0.1.21, Claude Code 2.1.325 and
Codex 0.167.0. It used a scratch state dir and server and its own Herdr space; agents were started by
real `cronbot tick` and `cronbot fire` calls.

| Case                                  | Claude                                                                                    | Codex                                                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Report `nothing`                      | stays hidden, reason recorded, terminal closed at turn end (else, first tick after 5 min) | same, through the mailbox                                                                                                  |
| Report `snooze 1h` on a recurring job | hidden; `retry_due` = now + 1h, series due unchanged                                      | same, through the mailbox                                                                                                  |
| Report `needs-you`                    | tab appears in the space, notification sent                                               | same                                                                                                                       |
| Agent ends its turn without reporting | promoted within seconds (Stop hook)                                                       | promoted through `notify`                                                                                                  |
| Permission prompt in `manual` mode    | promoted through the Notification hook                                                    | —                                                                                                                          |
| `report` in `manual` mode             | runs without a prompt (the per-run allow rule)                                            | —                                                                                                                          |
| `fire` (not `--quiet`)                | tab appears at once; the job is left alone                                                | same                                                                                                                       |
| Space already holds 20 tabs           | the agent stays hidden; a tick shows it once a tab in the space closes                    | same                                                                                                                       |
| `read-only` mode                      | —                                                                                         | the sandbox blocks the mailbox, so the agent asks for approval and stays hidden until the 30-minute backstop (known limit) |

Not verified: Linux, since herdr-core on Linux is still unconfirmed. Not verified: Codex `ask` mode
without the mailbox.
