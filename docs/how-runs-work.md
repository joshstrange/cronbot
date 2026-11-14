# How runs work

## Launch, hidden

Every minute, `cronbot tick` looks for due jobs. For each one (at most 3 per
tick, and at most 6 hidden runs at once) it:

1. records a run and writes a **brief**: the job's text and context, plus what
   to do at the end;
2. starts the job's agent in a Herdr terminal that carries cronbot's own labels
   but **not** the labels that make Herdr show it as a tab, so the window never
   sees it;
3. sends no notification.

The agent has `CRONBOT_RUN` set to its run id.

## The agent ends its run

```
cronbot report needs-you --summary "..."                  # before asking the user anything
cronbot report nothing  --reason "no new email since Tue"
cronbot report snooze 1d --reason "PR still in review"
```

- **nothing**: recorded, then the terminal is closed after the server has
  replied, so the agent's own call returns cleanly. A one-off becomes done; a
  recurring job simply waits for its next occurrence.
- **snooze D**: recorded, terminal closed. A one-off has its due time moved to
  now plus D. A recurring job gets a retry at now plus D and its series is
  untouched. If the retry would land at or after the next regular occurrence it
  is dropped, and the reason says so.
- **needs-you**: the run is promoted (below). The agent then carries on and asks
  its questions, all together.

After promotion the agent may report again (for example `snooze` after you
answer) to record the final outcome. That updates the record but never closes
the terminal.

## Promotion

Promoting a run makes it visible: cronbot adds the labels Herdr needs to show a
tab, waits for the window to adopt the terminal, names the tab
`<prefix><label>`, and sends a notification that focuses the tab when clicked.

- At most 8 promoted tabs per space. A promotion that cannot happen yet (space
  full, Herdr window closed) is deferred and retried each tick, up to 30 times.
- Then it **degrades**: it runs your `push_command`, shows a desktop
  notification and appends to your `notes_file`, whichever are configured. The
  hidden terminal is closed, but the notice includes the agent's resume command,
  so the session is not lost.
- Closing a promoted tab is not an outcome. The run keeps its state.

## Anything that is not a clear "nothing" gets promoted

The default is to show you. Only an explicit `nothing` or `snooze` stays quiet.

- **Stops without reporting.** The agent's stop signal runs
  `cronbot report --if-unreported`. If the run is still running it is promoted,
  with a reason noting it did not report.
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

| Signal | Claude Code | Codex |
|---|---|---|
| Stopped without reporting | `Stop` hook | `notify` |
| Waiting for input or approval | `Notification` hook | **none** |

Two limits worth knowing, both specific to Codex:

- **Codex hooks passed with `-c` never fire.** Codex only runs hooks from
  entries it trusts, and that trust lives in your own Codex config, which
  cronbot never writes. cronbot therefore uses Codex's `notify` setting for the
  turn-finished signal.
- **Codex has no waiting-for-approval signal.** A Codex run stuck on a
  permission prompt, in `read-only` or `ask` mode, is only caught by the
  30-minute backstop. In the auto modes the agent is told to `report needs-you`
  when an action is blocked, which is the main defence.

## Manual firing and recurrence

- `cronbot fire <id>` promotes at launch: the tab appears immediately, because
  you are usually testing or want it now. `--quiet` launches it hidden like a
  scheduled run. `--consume` also counts it as the job's dispatch: it re-arms or
  finishes the job.
- A recurring series advances **at dispatch**, from the original due time (never
  from now), whatever the run's outcome.
- The **pile-up guard** skips a job whose previous occurrence still has an open
  run, hidden runs included, so a slow job never stacks up. Recurring tab names
  carry the date of the occurrence. During migration it also respects tabs left
  open by claude-reminders.

## Other limits

Done jobs are kept for 90 days, briefs for 30; the log keeps its last 2000 lines.

## Herdr on Linux

cronbot's dispatch depends on Herdr's terminal tooling (`hc`). That it behaves
the same on Linux as on macOS is **unverified**. Everything else (the store, the
API, the CLI, systemd units, notifications) is covered by the test suite on
Linux with stubs, but launching a real agent into a real Herdr on Linux has not
been confirmed. Treat Linux dispatch as experimental.

## Verified on

Pending: manual end-to-end (see release checklist).
