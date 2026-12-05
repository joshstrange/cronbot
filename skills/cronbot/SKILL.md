---
name: cronbot
description: Schedule a future agent session with cronbot, which runs on this machine and opens in Herdr, to follow up on something from this conversation or to check in on something regularly. Use when the user says remind me, check back on this in a week, check in on X every few days, follow up on this later, circle back, ping me about this, revisit this in a few days, don't let me forget, keep an eye on this, set a reminder, or types /cronbot. Also use when they ask what follow-ups are scheduled, or want one moved, snoozed or cancelled. Captures the current directory and enough context that a cold session can pick the thread back up.
---

# cronbot

Turn "let's check back on this in a week" into a real thing that happens.

`cronbot add` writes a job to a local store. The `cronbot daemon` service (installed by
`cronbot install`) ticks every minute, and when a job comes due it starts a coding agent (Claude Code or
Codex) in the right directory with the check already underway. The run is
hidden. If the agent finds nothing to report, no one is bothered. If it needs
the user, its tab appears in Herdr with a notification, so the user finds a live
agent waiting on a question rather than a notification to act on.

That future agent has **no conversation history**. Everything it needs has to be
in the job. That is the whole job here.

Recurring check-ins work the same way: "check in on the mirror every few days"
is one job with `--every`, and each occurrence is its own hidden run that only
surfaces when there is something to say.

## Do this

### 1. Resolve the time yourself

Never pass a phrase to `cronbot`. It does not parse English on purpose, so a
misreading surfaces in this conversation instead of a week from now.

You know today's date. Convert what the user said into an absolute value:

| They said | You pass |
|---|---|
| "in a week" | `--in 1w` |
| "in a couple weeks" | `--in 2w` |
| "in a month" | `--in 1mo` (`m` is minutes; `1M` is refused as ambiguous) |
| "in 20 minutes" | `--in 20m` |
| "tomorrow morning" | `--at <tomorrow's date>` (fires 09:00) |
| "at 3pm" | `--at 15:00` (today, or tomorrow if 15:00 has passed) |
| "next Tuesday" | `--at YYYY-MM-DD` for the next Tuesday strictly after today |
| "next week" | `--at YYYY-MM-DD` for the Monday of next week |
| "end of the month" | `--at YYYY-MM-DD` for the last weekday of this month |
| "check in on this every few days" | `--at <date in 3 days> --every 3d` |
| "every Monday" | `--at <the next Monday> --every 1w` |
| "every couple weeks until the launch" | `--in 2w --every 2w --until YYYY-MM-DD` |

`--at` takes only `YYYY-MM-DD`, `"YYYY-MM-DD HH:MM"` (24-hour) or `HH:MM`. A
bare date fires at 09:00 local; add a time when the user named one. `--in`
keeps the current time of day, so "in a week" said at 11pm fires at 11pm; use
`--at` with the date when a morning run suits better.

`--in`, `--every` and `cronbot snooze` take a number and a lowercase unit with
no space: `m` minutes, `h` hours, `d` days, `w` weeks, `mo` months, `y` years
(`30m`, `6h`, `3d`, `2w`, `1mo`). `--every` must be at least `1h`.

`--until` takes a date, and a bare date means 09:00 that day, so a run due later
that day does not happen. When the conversation has a natural end (an event's
last day, a deadline, a release date), use it as `--until` rather than leaving
the job open-ended. If the end ("the launch", "when the PR merges") has no date
you know, ask for one or leave `--until` off and say so.

When a phrase has two fair readings ("next Tuesday" said on a Sunday or
Monday, "end of the month" on its last day), pick one and name the date in your
confirmation so the user can correct it.

### 2. Capture the directory

Run `pwd` and pass it as `--cwd`. The agent starts there, so it decides which
repo the future agent wakes up in. In a git worktree, use the worktree path, not
the main checkout. Only fall back to `$HOME` if the conversation genuinely is
not in a project.

The agent must already trust that folder. If `cronbot add` warns that Claude
Code (or Codex) has never run there, the job will not run when it comes due:
tell the user to open the agent in that folder once and accept the trust
prompt, or pick a folder they already use.

### 3. Write the context for a stranger

This is the part that makes or breaks the job. "Check if that worked" is useless
to a cold session. Write 3 to 8 sentences of concrete nouns covering:

- what we were doing and why;
- the state it was left in: branch, PR number, file paths, service names,
  hostnames, URLs, IDs;
- what specifically is uncertain and needs re-checking;
- what "resolved" would look like.

No unbound pronouns: no "it", "that", "the thing we changed". **Name the
files**, because opening them is the future agent's fastest route back into
context.

Pass it on stdin with `--context-stdin` and a quoted heredoc, so a paragraph
never has to survive shell quoting.

### 4. Pick a space and an agent

`--workspace` names a Herdr space. Leave it off for the configured default
(`default_workspace` in cronbot's config, `cronbot` unless changed). Pass
`--workspace` only when the follow-up is intrinsically tied to an existing
space and the user said so or it is unmistakable. A space that does not exist
is created when the job's tab first appears, so a misspelling makes a stray
space rather than an error. Names match exactly, so read the real ones rather
than guessing:

```bash
herdr-app ls | node -e 'for (const s of JSON.parse(require("fs").readFileSync(0, "utf8")).spaces) if (!s.machine) console.log(s.name)'
```

`--agent claude|codex` picks which agent runs the job. Leave it off to use the
configured default, unless the user asked for the other one.
`--permission-mode` can only make the agent stricter than its configured
default, never looser (Claude: `plan`, `dontAsk`, `manual`, `acceptEdits`,
`auto`; Codex: `read-only`, `ask`, `approve-for-me`). Leave it off unless the
user asked for a more locked-down run. A Codex job in `read-only` cannot report
quietly, so every run of it reaches the user.

### 5. Call it

```bash
cronbot add "Check whether the docs mirror actually caught up" \
  --at 2026-09-04 \
  --cwd "$(pwd)" \
  --every 1w \
  --label docs-mirror-catchup \
  --context-stdin <<'CTX'
We set up a push mirror from the project's GitHub repository to the self-hosted
Git server (reachable via `ssh git-host`), configured in .mirror/config.yml on
the docs-mirror branch. Only git history mirrors; issues and PRs deliberately
do not. At the time, the last successful sync in the server's UI was
2026-08-28 14:02 and we were not sure the post-receive hook was firing on
force-pushes. Resolved looks like: the mirror's last-sync timestamp tracks the
newest commit on main within a few minutes.
CTX
```

Other flags: `--label <slug>` sets the label, which names the tab and lets the
job be referred to later (default: derived from the text, and given a suffix if
taken); `--context "<text>"` passes short context inline; `--json` prints the
created job as JSON.

### 6. Check the result and confirm in one line

`cronbot add` prints one line:

```
⏰ docs-mirror-catchup - Fri Sep 4 at 9:00am (in 7d), in /home/me/projects/docs, repeating every 1w. (j-20260828-3f9a2c)
```

Read it before you tell the user anything. cronbot refuses an `--at` more than
a day in the past, but a time earlier today is accepted and runs at the next
tick, within a minute. If the relative part says "ago", or is far from what the
user asked for (`in 1m` where they meant a month), the time is wrong: fix it at
once with `cronbot edit <id> --at ...`. Pass on any warning it printed, above all the
folder-trust one.

Then echo back the **resolved absolute date**, the label and the id, taken
from that line, so a misparse is caught right now:

> Set docs-mirror-catchup: Fri Sep 4 at 9:00am, in ~/projects/docs,
> repeating weekly. (j-20260828-3f9a2c)

### 7. Only when asked

Never create a job as a side effect of some other task.

## The rest of the CLI

```
cronbot list [--all] [--json]     what is pending
cronbot next                      the soonest one
cronbot show <id>                 full record as JSON
cronbot edit <id> --text ...      change one in place, keeping its id
cronbot snooze <id> 1w            push it, and every later occurrence, further out
cronbot done <id>                 mark it done without running it
cronbot rm <id>...                cancel it
cronbot fire <id>                 run it now, tab visible, as a test
cronbot runs [id] [--json]        the run history
cronbot ui                        sign-in link for the web UI
cronbot doctor                    why didn't my job fire?
```

A job is referred to by its full id, any unique prefix of it, its hex tail, or
its **exact** label: `cronbot show docs-mirror-catchup`, not
`cronbot show docs-mirror`.

Prefer `cronbot edit` over `rm` + `add` when the user wants to change something
already scheduled: `add` mints a new id, and the id is what the brief, the
notification and the run history are keyed on. `edit` takes `add`'s flags,
with `--text` for the text. Pass `''` to clear a field. Editing the due date of a recurring job moves
**every** future occurrence, so say so when you do it.

`cronbot snooze <id> 1w` adds the duration to the job's current due time (to
now, if it is overdue), not to today: a job due in 3 days snoozed by `1w` runs
in 10 days. On a recurring job it moves the **series**, so every later
occurrence moves too. To set an exact new time, use `cronbot edit <id> --at
...`. The web UI's Snooze moves only **one run** and leaves the series alone,
so tell the user which one they are getting.

`cronbot fire <id>` is a test run: the job's schedule is left exactly as it
was. Add `--consume` to count it as the job's real run.

If the user asks "what am I supposed to be following up on?", answer from
`cronbot list`, not from memory.

## When you are the agent that a job started

You will be started with a one-line prompt pointing at a brief file, and
`CRONBOT_RUN` set in your environment. Read the brief first: it is the job.
Restate the ask, then check it against the **current** state rather than
describing what the brief says.

Your run ends with a report. The run is hidden until you say otherwise. Run the
report commands **exactly as the brief writes them**: they carry the full path
to cronbot and your run id, and they are the commands your permissions already
allow, so they work even where a bare `cronbot` is not on the `PATH` or would
stop at a permission prompt. Their shape:

```
cronbot report needs-you --summary "..."                  # before asking the user anything
cronbot report nothing  --reason "no new email since Tue"
cronbot report snooze 1d --reason "PR still in review"
```

Before you report, write the closing summary the brief asks for: what you
checked, what you found or changed, and anything the user should do next.

- Nothing to tell the user: `report nothing` with a reason, then stop.
- Not ready yet: `report snooze <duration>` with a reason.
- Anything the user needs to see or decide, or an action you need is blocked or
  needs approval: `report needs-you` first, saying what is open or blocked. That
  brings your tab up for the user. Then ask.

Do not ask a question just to end a turn. If the check leaves something
genuinely open, collect **every** open question and ask them together: in
Claude Code, in a single `AskUserQuestion` call. Asking one, going away to
work, then coming back with another is the thing this is meant to avoid. If you
stop without reporting, the run is shown to the user anyway, so always report.

You cannot snooze, edit, finish or delete your own job until your run has been
shown to the user (after `needs-you`); use `report snooze` instead. Once the
user has seen it and says "not yet, ask me again next week", report again with
`report snooze 1w`: a one-off moves to a week from now, and a recurring job
gets one extra run a week from now without its schedule moving (dropped if its
next regular run comes first). Use `cronbot snooze` or
`cronbot edit` on the job only when the user wants the schedule itself changed
("move this to Thursdays").
