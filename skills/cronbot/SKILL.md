---
name: cronbot
description: Schedule a future agent session to follow up on something from this conversation, or to check in on something regularly. Use when the user says remind me, check back on this in a week, check in on X every few days, follow up on this later, circle back, ping me about this, or revisit this in a few days. Captures the current directory and enough context that a cold session can pick the thread back up.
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

## Do this

### 1. Resolve the time yourself

Never pass a phrase to `cronbot`. It does not parse English on purpose, so a
misreading surfaces in this conversation instead of a week from now.

You know today's date. Convert what the user said into an absolute value:

| They said | You pass |
|---|---|
| "in a week" | `--in 1w` |
| "in a couple weeks" | `--in 2w` |
| "tomorrow morning" | `--at <tomorrow's date>` (fires 09:00) |
| "next Tuesday" | `--at YYYY-MM-DD` for the next Tuesday strictly after today |
| "end of the month" | `--at YYYY-MM-DD` for the last weekday of this month |
| "in 20 minutes" | `--in 20m` |
| "every couple weeks until the launch" | `--in 2w --every 2w --until YYYY-MM-DD` |

A bare date fires at 09:00 local. Add a time with `--at "YYYY-MM-DD HH:MM"` when
the user named one. `--every` takes `N(m|h|d|w|mo|y)` and must be at least 1h.

### 2. Capture the directory

Run `pwd` and pass it as `--cwd`. The agent starts there, so it decides which
repo the future agent wakes up in. In a git worktree, use the worktree path, not
the main checkout. Only fall back to `$HOME` if the conversation genuinely is
not in a project.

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

Pass it on stdin so a paragraph never has to survive shell quoting.

### 4. Pick a space and an agent

`--workspace` names a Herdr space. Leave it off for the configured default.
Pass `--workspace` only when the follow-up is intrinsically tied to an existing
space and the user said so or it is unmistakable. A space that does not exist is
created when the job's tab first appears, so a misspelling makes a stray space
rather than an error. Names match exactly.

`--agent claude|codex` picks which agent runs the job. Leave it off to use the
configured default, which is almost always right. `--permission-mode` can only
make the agent stricter than its configured default, never looser. Leave it off
unless the user asked for a more locked-down run.

### 5. Call it

```bash
cronbot add "Check whether the docs mirror actually caught up" \
  --at 2026-09-04 \
  --cwd "$(pwd)" \
  --every 1w \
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

### 6. Confirm in one line

Echo back the **resolved absolute date** and the id, so a misparse is caught
right now:

> Set docs-mirror-catchup: Fri Sep 4 at 9:00am, in ~/projects/docs,
> repeating weekly. (r-20260828-3f9a2c)

### 7. Only when asked

Never create a job as a side effect of some other task.

## The rest of the CLI

```
cronbot list [--all] [--json]     what is pending
cronbot next                      the soonest one
cronbot show <id>                 full record as JSON
cronbot edit <id> --text ...      change one in place, keeping its id
cronbot snooze <id> 1w            push the whole series further out
cronbot daemon                    the resident service (cronbot serve is an old alias)
cronbot ui                        sign-in link for the web UI
cronbot done <id>                 mark it done without running it
cronbot rm <id>...                cancel it
cronbot fire <id>                 run it now, tab visible
cronbot runs [id] [--json]        the run history
cronbot doctor                    why didn't my job fire?
```

A job is referred to by its full id, any unique prefix of it, its hex tail, or
its **exact** label: `cronbot show docs-mirror`, not `cronbot show docs`.

Prefer `cronbot edit` over `rm` + `add` when the user wants to change something
already scheduled: `add` mints a new id, and the id is what the brief, the
notification and the run history are keyed on. Pass `''` to clear a field.
Editing the due date of a recurring job moves **every** future occurrence, so
say so when you do it.

`cronbot snooze` moves the **series** (every later occurrence moves too). The
web UI's Snooze moves only **one run** and leaves the series alone, so tell the
user which one they are getting.

If the user asks "what am I supposed to be following up on?", answer from
`cronbot list`, not from memory.

## When you are the agent that a job started

You will be started with a one-line prompt pointing at a brief file, and
`CRONBOT_RUN` set in your environment. Read the brief first: it is the job.
Restate the ask, then check it against the **current** state rather than
describing what the brief says.

Your run ends with `cronbot report`. The run is hidden until you say otherwise:

```
cronbot report needs-you --summary "..."                  # before asking the user anything
cronbot report nothing  --reason "no new email since Tue"
cronbot report snooze 1d --reason "PR still in review"
```

- Nothing to tell the user: `report nothing` with a reason, then stop.
- Not ready yet: `report snooze <duration>` with a reason.
- Anything the user needs to see or decide, or an action you need is blocked or
  needs approval: `report needs-you` first, saying what is open or blocked. That
  brings your tab up for the user. Then ask.

Do not ask a question just to end a turn. If the check leaves something
genuinely open, collect **every** open question and ask them together in one
message. Asking one, going away to work, then coming back with another is the
thing this is meant to avoid. If you stop without reporting, the run is shown to
the user anyway, so always report.

You cannot snooze, edit, finish or delete your own job until your run has been
shown to the user (after `needs-you`); use `cronbot report snooze` instead.
