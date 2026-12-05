# Configuration

An optional TOML file at `${XDG_CONFIG_HOME:-~/.config}/cronbot/config.toml`.
A missing file means all defaults. An unknown key or a bad value is an error
naming the file and the key, so a typo never silently does nothing.

State (database, token, log, briefs) lives in
`${XDG_STATE_HOME:-~/.local/state}/cronbot/`, which cronbot keeps at mode 0700
because it holds job text and run summaries. `CRONBOT_CONFIG_DIR` and
`CRONBOT_STATE_DIR` override both locations.
Set `CRONBOT_NOTIFY=off` to silence desktop notifications (the test suite
does this).

`cronbot install` pins the two directories it resolved: it writes them as
`CRONBOT_STATE_DIR` and `CRONBOT_CONFIG_DIR` into the services' environment and
exports them from the `<state>/bin/cronbot` shim, and every agent is started
with them too. So the services, the shim and an agent's `cronbot report` all
use the same token and server, even though launchd, systemd and Herdr never see
your shell's variables. After changing either location, run `cronbot install`
again.

## Keys

```toml
default_agent = "claude"      # "claude" or "codex"
default_workspace = "cronbot" # the Herdr space tabs appear in
tab_prefix = "⏰ "            # prepended to every tab name
user_name = "Sam"             # optional: what agents call you

# Optional fallbacks, used when a run cannot be shown (see below):
push_command = "/path/to/notify-me"  # run by /bin/sh -c, with JSON on stdin
notes_file = "/path/to/notes.md"     # an entry is inserted here, newest first

[serve]
port = 7477
hosts = ["127.0.0.1"]

[ask]
cwd = "~"                     # where an ask's agent starts when the request names no folder

[agents.claude]
command = "claude"
args = []                     # extra flags, e.g. ["--chrome"]; see below
permission_mode = "auto"
allow_bypass = false          # must be true for permission_mode = "bypassPermissions"

[agents.codex]
command = "codex"
args = []
permission_mode = "approve-for-me"
```

All of these are optional. `default_agent`, the agents' `command` and the
`serve` port are the ones most people touch.

## Agent commands

Herdr starts each agent from its own environment, whose `PATH` (a GUI app's,
on macOS) usually lacks where agents are installed. So before every launch the
dispatcher resolves the agent's `command` to an absolute path, searching its
`PATH` with `~/.local/bin`, `~/bin`, `/opt/homebrew/bin` and `/usr/local/bin`
added. A command found nowhere is not launched: the job is degraded at once
with "agent binary not found". If yours lives elsewhere, set `command` to its
absolute path. `cronbot doctor` checks the same resolution.

## Letting Claude use your browser

`args` is passed to the agent after its permission flags. A common one for
Claude is `--chrome`, which lets a run use Claude in Chrome: your real browser,
signed in as you. It is off by default, because a scheduled run is
unattended: pages it reads can carry instructions, and nothing stops a run from
acting on them in your signed-in sessions. Turn it on when you want runs that
check dashboards or web pages:

```toml
[agents.claude]
args = ["--chrome"]
```

## When a run cannot be shown

A run is degraded when it should be shown but cannot be (the Herdr window
stays closed, the space is full, its terminal died first). cronbot then uses
every fallback that is configured, once:

- **`push_command`** runs as `/bin/sh -c '<push_command>'` with one JSON object
  on stdin: `{"job_id", "text", "cwd", "reason"}`. When the run's agent had
  started, `reason` ends with a line `resume: cd <dir> && <agent> --resume <id>`
  (Codex: `codex resume <id>`) so the session can be picked up by hand. The
  command gets no arguments; read stdin.
- **A desktop notification**, with the same resume line.
- **`notes_file`**: an entry is inserted under the file's first `## ` heading
  (the file and a `## Undelivered` heading are created if missing), newest
  first:

  ```markdown
  - **2026-01-02 09:00** - <job text>
    - due <due>, <reason>
    - resume: `cd <dir> && claude --resume <id>`
    - `cd <cwd>` then `cronbot show <job id>`
  ```

  The `resume` line appears only when the agent had started.

## Permission modes

Every job runs an agent on your machine with your access, and quiet runs are
never seen unless you look at the history. The permission mode is therefore a
per-agent setting, never hard-coded. Choices, strictest to loosest:

| Agent  | Default          | Choices                                                                 |
| ------ | ---------------- | ----------------------------------------------------------------------- |
| Claude | `auto`           | `plan`, `dontAsk`, `manual`, `acceptEdits`, `auto`, `bypassPermissions` |
| Codex  | `approve-for-me` | `read-only`, `ask`, `approve-for-me`, `bypass`                          |

- `bypassPermissions` also requires `allow_bypass = true`, which adds
  `--allow-dangerously-skip-permissions`.
- Codex's `bypass` maps to `--dangerously-bypass-approvals-and-sandbox`.

### Jobs may only tighten

`cronbot add --permission-mode <mode>` (and `edit`) sets a mode for one job, but
only one **equal to or stricter than** that agent's configured mode. Anything
looser is refused ("a job may only tighten permissions"). Otherwise anything
able to create a job could ask for bypass. To run a job looser, change the
agent's configured mode in `config.toml`; that is deliberately a change only you
can make.

### A run can schedule runs

Every agent runs as you, so it can read the token in the state directory and
use the whole API, including adding jobs. That is how "check again tomorrow"
works, and it also means a run that was talked into something by a page or a
file can schedule more of it. Keep the configured modes as strict as your jobs
allow, and look at `cronbot list` now and then.

### Reporting under the stricter modes

A quiet run ends with the agent running `cronbot report nothing`, a shell
command. So that this needs no approval in Claude's `manual`, `acceptEdits` or
`dontAsk` modes, each run's own settings file allows exactly that one command
(`Bash(<cronbot> report:*)`) and nothing else; your own Claude settings are
never touched. Two cases are not verified yet:

- Claude's `plan` mode may not run shell commands at all, so a `plan` run may
  be unable to report and end at its stop signal (shown to you) instead.
- Codex's sandboxes block the report's loopback HTTP call. In `ask` and
  `approve-for-me` the run is given write access to the report mailbox
  (`<state>/inbox`) and the report arrives that way. A `read-only` run can't
  write it, so it can't report quietly and is shown to you when it stops. See
  [how-runs-work.md](how-runs-work.md#the-report-mailbox).

### A blocked action means the user is needed

In the auto modes a risky action may be refused outright instead of turned into
a prompt, so no signal fires. The agents are told: if an action you need is
blocked or needs approval, `report needs-you` and say what was blocked. See
[how-runs-work.md](how-runs-work.md) for the signals that catch the rest.

## Servers, tokens and the web UI

`serve.hosts` defaults to loopback only. The daemon requires a bearer token for
the API, stored in `serve.token` in the state directory and created by
`cronbot install`. Binding other interfaces exposes that API to your network;
only do so deliberately.

The web UI is served on the same port, at `/ui/`, and signs in with
`cronbot ui` (see [web-ui.md](web-ui.md)). There is no TLS: use it on loopback
or a private network such as Tailscale. To reach it from a phone on a tailnet,
add the machine's tailnet address to the hosts and restart the daemon:

```toml
[serve]
hosts = ["127.0.0.1", "<tailnet-ip>"]
```

then open `http://<tailnet-ip>:7477/ui/`. A request is accepted only when its
`Origin` is the address it was sent to, so an HTTPS proxy in front (such as
`tailscale serve`) will get 403 on sign-in and saves.
