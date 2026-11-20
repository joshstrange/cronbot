<p align="center"><img src="apps/web/public/favicon.svg" width="128" alt="cronbot's mascot: a smiling calendar page with a green check"></p>
<h1 align="center">cronbot</h1>
<p align="center"><em>it doesn't just remind you. it does it.</em></p>

**cronbot schedules AI coding agents.** A reminder tells you to go and check
something. cronbot goes and checks it: at the time you pick, it starts Claude
Code or Codex in the right directory, with everything the agent needs to pick
the thread back up. If the agent finds nothing to tell you, you are never
bothered. If it needs you, its tab appears in Herdr with a
notification, and you find a live agent waiting with a question instead of a
chore.

## Requirements

- Node 24 or newer
- Herdr, the terminal workspace manager cronbot launches
  agents into
- Claude Code and/or Codex, installed and logged in
- macOS or Linux. Linux support is unverified end to end: see
  [Herdr on Linux](docs/how-runs-work.md#herdr-on-linux)

## Install

```bash
npm i -g cronbot
cronbot install
cronbot doctor
```

`cronbot install` writes a small launcher, creates the server's access token and
starts one background service, the daemon: the HTTP server, the web UI and a
scheduler that ticks once a minute. On macOS it is a LaunchAgent
(`com.cronbot.daemon`), on Linux a systemd user unit (`cronbot.service`).
`cronbot doctor` tells you what is and is not working.

## Examples

A one-off, from a project directory:

```bash
cronbot add "Check whether the nightly build went green after the cache fix" \
  --in 2d --cwd "$(pwd)" \
  --context "We changed the cache key in .github/workflows/ci.yml on branch fix-cache. Resolved means three green nightlies in a row."
```

A recurring job, with the agent chosen explicitly:

```bash
cronbot add "Look for new reviews on the open PR and summarise them" \
  --at "09:00" --every 1d --until 2026-12-31 --agent codex --cwd "$(pwd)"
```

Day to day:

```bash
cronbot list            # what is pending
cronbot next            # the soonest one
cronbot fire <id>       # run one now, with its tab visible
cronbot runs <id>       # what happened each time
cronbot snooze <id> 1w
```

Times are never parsed from English. `--at` takes `YYYY-MM-DD`,
`YYYY-MM-DD HH:MM`, or `HH:MM`; `--in` and `--every` take `N` plus one of
`m h d w mo y` (`--every` must be at least `1h`). A bare date fires at 09:00.

There is also a Claude Code skill, in [`skills/cronbot/SKILL.md`](skills/cronbot/SKILL.md).
Copy it to `~/.claude/skills/cronbot/` and Claude will schedule follow-ups when
you say "check back on this in a week".

## Web UI

The daemon also serves a web UI at `http://127.0.0.1:7477/ui/`: what is coming,
a calendar, job history, adding and editing jobs, and **Waiting on you**, the
runs that need an answer. Sign in with `cronbot ui` (it prints a single-use link
and a QR code; `--open` opens it here). To use it from a phone over Tailscale,
add the machine's tailnet address to `serve.hosts`. It is plain HTTP, so keep it
on a private network. Details in [docs/web-ui.md](docs/web-ui.md).

## MCP server

The daemon also answers MCP at `POST /mcp`, so a chat client can list what you
have scheduled and add a follow-up. It takes the bearer token only. Details in
[docs/mcp.md](docs/mcp.md).

## How runs end

A run starts **hidden**: no tab, no notification. It ends when the agent calls
`cronbot report`:

| Outcome | What happens |
|---|---|
| `nothing` | recorded with its reason; the hidden terminal is closed. A one-off becomes done. |
| `snooze <dur>` | recorded; the terminal is closed. A one-off moves later. A recurring job gets a retry and its series is unchanged. |
| `needs-you` | the run is **promoted**: its tab appears in your Herdr space and you are notified. The agent carries on and asks. |

Anything that is not a clear `nothing` or `snooze` is promoted. If an agent
stops without reporting, or hangs, you see it. Quiet runs are never lost: they
are all in `cronbot runs`. Details in [docs/how-runs-work.md](docs/how-runs-work.md).

## Configuration

An optional TOML file at `~/.config/cronbot/config.toml`. Defaults work. See
[docs/configuration.md](docs/configuration.md) for every key, including the
permission mode each agent runs with.

## Things that will bite you

- **The daemon must be running** for every command except `tick`. If it is not,
  the CLI says so and prints the restart command. An agent's `cronbot report` is
  the exception: it is queued in a mailbox in the state directory and applied by
  the next `daemon` or `tick`. The scheduler runs in its own thread, so a busy
  web request never delays a job, and a stalled scheduler restarts the daemon.
  If the port is taken, jobs still fire: the daemon keeps trying to bind every
  10 s, and `cronbot doctor` shows why under `http server`.
- **A job may only tighten permissions**, never loosen them past the agent's
  configured mode. Asking for something looser is refused.
- **Folder trust.** An agent in a directory it has never trusted stops at a
  trust dialog. cronbot reads the agents' own trust files, never writes them,
  and `cronbot doctor` warns about it. Trust the directory once by hand.
- **Codex has no "waiting for approval" signal.** A Codex run stuck on a
  permission prompt in `read-only` or `ask` mode is only caught by the 30-minute
  backstop. See [docs/how-runs-work.md](docs/how-runs-work.md).
- **The Herdr window must be open to show a tab.** If it is closed when a run is
  promoted, cronbot retries for a while, then falls back to your `push_command`,
  a desktop notification and your `notes_file`, whichever are configured.
- **Everything is local.** The database is in `~/.local/state/cronbot/`. Nothing
  leaves your machine except what your agents do.
- **Time is wall clock.** A job due "09:00" stays 09:00 across daylight saving.

## Migrating

Coming from claude-reminders: [docs/migrating-from-claude-reminders.md](docs/migrating-from-claude-reminders.md).

## Development

A TypeScript npm-workspaces monorepo: see [docs/architecture.md](docs/architecture.md).

```bash
npm install
npm run build && npm run lint && npm test
```

MIT licensed.
