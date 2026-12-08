<p align="center"><img src="apps/web/public/favicon.svg" width="128" alt="cronbot's mascot: a smiling calendar page with a green check"></p>
<h1 align="center">cronbot</h1>
<p align="center"><em>it doesn't just remind you. it does it.</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/cronbot"><img src="https://img.shields.io/npm/v/cronbot" alt="npm version"></a>
  <a href="https://github.com/joshstrange/cronbot/actions/workflows/ci.yml"><img src="https://github.com/joshstrange/cronbot/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT licence"></a>
</p>

**cronbot schedules AI coding agents.** A reminder tells you to go and check
something. cronbot goes and checks it. At the time you pick, it starts Claude
Code or Codex in the right directory, with a brief that has everything the agent
needs to pick the thread back up.

- If the agent finds nothing worth telling you, you are never bothered. The run
  is recorded and its terminal closes.
- If it needs you, its tab appears in [Herdr](https://herdr.dev) with a
  notification, and you find a live agent waiting with a question instead of a
  chore.

Say "check back on this in a week" to Claude, and a week later an agent
actually checks.

<p align="center">
  <img src="docs/images/upcoming.png" width="760" alt="The web UI's Upcoming page: jobs grouped by day, two runs waiting on you, and one job's details and history">
</p>

## How a job runs

```mermaid
flowchart TD
    add["<b>You schedule it</b><br/>cronbot add, the Claude Code skill,<br/>the web UI or MCP"] --> pending[("Job: pending")]
    pending -->|"due: the daemon ticks every minute"| launch{"Can it start?"}
    launch -->|"same tab still open"| skipped["Skipped"]
    launch -->|"folder not trusted,<br/>agent not installed"| degraded["Degraded: your fallbacks<br/>(push command, notification, notes file)"]
    launch -->|yes| hidden["<b>Hidden run</b><br/>Claude or Codex starts in the job's folder,<br/>reads the brief, does the check.<br/>No tab, no notification."]
    hidden -->|"cronbot report nothing"| quiet["Recorded quietly.<br/>Terminal closes."]
    hidden -->|"cronbot report snooze 2d"| snoozed["Recorded.<br/>Tries again in 2 days."]
    hidden -->|"cronbot report needs-you,<br/>or no report, or it hangs"| promoted["<b>Promoted</b><br/>Tab appears in Herdr with a notification.<br/>The agent asks its question."]
    promoted --> you["You answer in the tab.<br/>The run stays in Waiting on you<br/>until you close the tab or dismiss it."]
    quiet --> next{"One-off or recurring?"}
    snoozed --> pending
    you --> next
    skipped --> next
    degraded --> next
    next -->|"one-off"| done[("Job: done")]
    next -->|"recurring (--every)"| pending
```

Anything that is not a clear "nothing" or "snooze" is shown to you. An agent that
stops without reporting, or hangs, still ends up in front of you. Quiet runs are
never lost: every run is in `cronbot runs` and the web UI's history. The details
are in [docs/how-runs-work.md](docs/how-runs-work.md).

## Getting started

### What you need

- **macOS or Linux.** Linux works but has not been tested end to end yet: see
  [Herdr on Linux](docs/how-runs-work.md#herdr-on-linux).
- **Node 24 or newer.**
- **[Herdr](https://herdr.dev)**, the terminal workspace manager that cronbot
  starts agents in. Its window must be running for a tab to appear.
- **Claude Code and/or Codex**, installed and signed in.

### Install

```bash
npm i -g cronbot
cronbot install   # a launcher, an access token, one background service, and the skill
cronbot doctor    # what is and isn't working, with the fix for each
```

`cronbot install` starts the **daemon**: the scheduler (it ticks once a minute),
the HTTP API, the web UI and the MCP endpoint, all in one process. On macOS it
is a LaunchAgent (`com.cronbot.daemon`), on Linux a systemd user unit
(`cronbot.service`). Run `cronbot install` again after upgrading cronbot or
Node.

To upgrade an installed copy to a release that was just published (it waits
for npm, installs, restarts the daemon and checks it came back), use
`scripts/upgrade-local.sh <version>`; see
[Upgrading an installed copy](docs/releasing.md#upgrading-an-installed-copy).

### Trust your project folders

An agent started in a folder it has never trusted stops at a trust prompt that
nobody is there to answer. Open Claude Code (or Codex) in each folder you will
schedule jobs in, once, and accept the prompt. `cronbot doctor` lists any job
whose folder is not trusted yet.

### The skill: how your agents schedule follow-ups

cronbot ships a skill for Claude Code (and Codex). With it, Claude turns "check
back on this in a week" into a cronbot job, with a brief good enough for an
agent that has none of today's context.

`cronbot install` offers to link it into `~/.claude/skills/cronbot` (and
`~/.codex/skills/cronbot` when Codex is installed). It is a link to the copy
inside the package, not a copy of it, so upgrading cronbot upgrades the skill.
Use `cronbot install --skill` to link it without being asked (in a script, say)
or `--no-skill` to skip it. `cronbot doctor` tells you whether it is linked, and
`cronbot uninstall` removes the link.

### Schedule something

```bash
cd ~/code/my-project
cronbot add "Check whether the nightly build went green after the cache fix" --in 1d \
  --context "We changed the cache key in .github/workflows/ci.yml on branch fix-cache. Resolved means three green nightlies in a row."
cronbot list
cronbot fire <id>   # don't wait: run it now, with its tab shown
```

## Five ways in

cronbot is built to run headless. Day to day you talk to your agent, it
schedules the follow-up, and you only hear back when a run needs you. The CLI
is there for a look at what is pending, and the web UI is a companion for your
phone.

### 1. From a Claude Code conversation (the skill)

Once the skill is installed, just say it: "remind me to check the deploy
tomorrow morning", "check in on this PR every couple of days until it merges".
Claude works out the absolute time, writes the brief and runs `cronbot add`. It
never passes English to cronbot, so a misreading shows up now rather than in a
week.

### 2. Just say it: `cronbot ask` and the web UI's Ask

When you are not already in a session, hand cronbot the words instead:

```bash
cronbot ask check whether the nightly build went green, tomorrow at 9
```

or type them into **Ask** in the web UI, on your phone. cronbot starts an agent,
hidden, whose only job is to schedule what you said: it works out the time,
picks the project folder from the ones your agent has used, looks at what you
named (the repo, the PR) to write the context, and runs `cronbot add`. If it
can't tell what you meant, it asks, and its tab opens in Herdr like any run
that needs you. Otherwise you never see it; the new job just appears. More in
[docs/how-runs-work.md](docs/how-runs-work.md#asks).

### 3. The CLI

```bash
# A one-off. The job runs in --cwd (default: here).
cronbot add "Look at the flaky test report" --at "2026-12-10 09:30"

# Recurring, with Codex instead of the default agent.
cronbot add "Summarise new reviews on the open PR" \
  --at 09:00 --every 1d --until 2026-12-31 --agent codex

cronbot list              # what is pending
cronbot next              # the soonest one
cronbot show <id>         # one job, as JSON
cronbot edit <id> --in 3d # change it, keeping its id
cronbot snooze <id> 1w
cronbot runs <id>         # what happened each time
cronbot done <id>         # finish it without running it
cronbot rm <id>
```

Times are never parsed from English. `--at` takes `YYYY-MM-DD`,
`YYYY-MM-DD HH:MM` or `HH:MM`. `--in` and `--every` take a number and one of
`m h d w mo y` (`--every` is at least `1h`). A bare date runs at 09:00. Times
are wall clock, so 09:00 stays 09:00 across daylight saving.

### 4. The web UI, mostly for your phone

You don't need the web UI. It exists so that, away from your desk, you can see
what is coming up, add a follow-up, or check on a run from your phone, over
Tailscale or another private network. The daemon serves it at
`http://127.0.0.1:7477/ui/`:

- **Upcoming:** what runs next, and each job's recent outcomes.
- **Calendar:** past runs and planned ones, by month.
- **Activity:** every run, with **Waiting on you** pinned at the top.
- **A job:** its history, edit, snooze, run now, and each Claude run's full
  conversation.

<p align="center">
  <img src="docs/images/phone-upcoming.png" width="250" alt="Upcoming on a phone">
  &nbsp;
  <img src="docs/images/phone-add.png" width="250" alt="Adding a job on a phone">
</p>

<p align="center">
  <img src="docs/images/activity.png" width="760" alt="Activity: runs waiting on you, then the history of every run">
</p>

<p align="center">
  <img src="docs/images/calendar.png" width="760" alt="The calendar: past runs and planned ones by month">
</p>

<p align="center">
  <img src="docs/images/conversation.png" width="760" alt="A run's conversation: what the agent did and what it wrote up">
</p>

Sign in with `cronbot ui`. It prints a single-use link and a QR code (`--open`
opens it in your browser). To use it from your phone over Tailscale, add the
machine's tailnet address to `serve.hosts`. It is plain HTTP, so keep it on
localhost or a private network. More in [docs/web-ui.md](docs/web-ui.md).

### 5. MCP, from a chat client

The daemon answers MCP at `POST /mcp` with two tools, `list_jobs` and `add_job`,
so a chat client can see what is scheduled and add a follow-up. It takes the
bearer token only:

```bash
claude mcp add --transport http cronbot http://127.0.0.1:7477/mcp \
  --header "Authorization: Bearer $(cat ~/.local/state/cronbot/serve.token)"
```

More in [docs/mcp.md](docs/mcp.md).

## How a run ends

The brief tells the agent to finish with `cronbot report`:

| The agent reports | What happens                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `nothing`         | Recorded with its reason. The hidden terminal closes. A one-off is done.                                                   |
| `snooze <dur>`    | Recorded, and the terminal closes. A one-off moves later. A recurring job gets one retry and keeps its schedule.           |
| `needs-you`       | The run is **promoted**: once the agent is waiting on you, its tab appears in your Herdr space and you get a notification. |

A run whose agent stops without reporting is shown at once. One that hangs is
shown after 30 minutes. If a run can't be shown (the Herdr window is closed, the
space is full), cronbot falls back to whatever you configured: a
`push_command`, a desktop notification and a `notes_file` entry.

## Safety

Every job runs an agent on your machine, as you, and quiet runs are never
watched. cronbot's defaults are set with that in mind:

- **Permission modes are per agent, in your config.** Claude runs in `auto`,
  Codex in `approve-for-me`. Bypass modes need an explicit `allow_bypass`.
- **A job may only tighten permissions**, never loosen them. A job that asks for
  a looser mode is refused, so whatever can create a job can't escalate.
- **No browser by default.** Claude's `--chrome` is opt-in through
  `agents.claude.args`.
- **Everything is local.** The database, briefs and token live in
  `~/.local/state/cronbot/`, mode 0700. Nothing leaves your machine except what
  your agents do.
- **A run can schedule runs.** Agents can use cronbot like you can, which is how
  "check again tomorrow" works. A run that was talked into something by a web
  page or a file could schedule more of it, so look at `cronbot list` now and
  then.

Details in [docs/configuration.md](docs/configuration.md#permission-modes).

## Configuration

Optional, in `~/.config/cronbot/config.toml`. The defaults work. The keys people
change most:

```toml
default_agent = "claude"        # or "codex"
default_workspace = "cronbot"   # the Herdr space tabs appear in
push_command = "/path/to/notify-me"   # a fallback when a run can't be shown

[agents.claude]
permission_mode = "auto"
args = ["--chrome"]             # let runs use your browser (off by default)

[serve]
port = 7477
hosts = ["127.0.0.1"]           # add a tailnet address to reach the web UI from a phone
```

Every key is in [docs/configuration.md](docs/configuration.md). An unknown key is
an error, so a typo never silently does nothing.

## Things that will bite you

- **The daemon must be running** for every command except `tick`. If it isn't,
  the CLI says so and prints the restart command. An agent's `cronbot report` is
  the exception: it waits in a mailbox in the state directory, and the daemon
  applies it when it is back.
- **Folder trust.** An agent in a folder it has never trusted stops at the trust
  prompt. cronbot reads the agents' trust files but never writes them. Trust the
  folder once by hand.
- **Codex has no "waiting for approval" signal.** A Codex run stuck on a
  permission prompt in `read-only` or `ask` mode is only caught by the 30-minute
  backstop.
- **The Herdr window must be open to show a tab.** If it is closed when a run is
  promoted, cronbot retries for a while, then uses your fallbacks.
- **nvm.** The service runs the exact Node binary you installed with. After a
  Node upgrade under nvm, run `cronbot install` again (`cronbot doctor` warns
  about this).

## Uninstall

```bash
cronbot uninstall   # stops the daemon, removes the service and launcher
npm rm -g cronbot
```

Your jobs and history stay in `~/.local/state/cronbot/`, and your config in
`~/.config/cronbot/`. Delete those too for a clean slate.

## Development

A TypeScript npm-workspaces monorepo: the CLI and daemon in `apps/cli`, the web
UI (Vue and Quasar) in `apps/web`, and the pieces in `packages/`. See
[docs/architecture.md](docs/architecture.md).

```bash
npm install
npm run build && npm run lint && npm test
```

Releases are tags on `release/vX.Y` branches, published to npm by CI. See
[docs/releasing.md](docs/releasing.md).

MIT licensed.
