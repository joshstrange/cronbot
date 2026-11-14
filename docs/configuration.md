# Configuration

An optional TOML file at `${XDG_CONFIG_HOME:-~/.config}/cronbot/config.toml`.
A missing file means all defaults. An unknown key or a bad value is an error
naming the file and the key, so a typo never silently does nothing.

State (database, token, log, briefs) lives in
`${XDG_STATE_HOME:-~/.local/state}/cronbot/`. `CRONBOT_CONFIG_DIR` and
`CRONBOT_STATE_DIR` override both locations.

## Keys

```toml
default_agent = "claude"      # "claude" or "codex"
default_workspace = "cronbot" # the Herdr space tabs appear in
tab_prefix = "⏰ "            # prepended to every tab name
user_name = "Sam"             # optional: what agents call you

# Optional fallbacks, used when a tab cannot be shown (Herdr window closed):
push_command = "/path/to/notify-me"  # run with the message as its argument
notes_file = "/path/to/notes.md"     # a line is appended here

[serve]
port = 7477
hosts = ["127.0.0.1"]

[compat]
claude_reminders_api = false  # also answer claude-reminders' old HTTP API

[agents.claude]
command = "claude"
args = ["--chrome"]           # extra flags. Set to [] to drop --chrome.
permission_mode = "auto"
allow_bypass = false          # must be true for permission_mode = "bypassPermissions"

[agents.codex]
command = "codex"
args = []
permission_mode = "approve-for-me"
```

All of these are optional. `default_agent`, the agents' `command` and the
`serve` port are the ones most people touch.

## Permission modes

Every job runs an agent on your machine with your access, and quiet runs are
never seen unless you look at the history. The permission mode is therefore a
per-agent setting, never hard-coded. Choices, strictest to loosest:

| Agent | Default | Choices |
|---|---|---|
| Claude | `auto` | `plan`, `dontAsk`, `manual`, `acceptEdits`, `auto`, `bypassPermissions` |
| Codex | `approve-for-me` | `read-only`, `ask`, `approve-for-me`, `bypass` |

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

### A blocked action means the user is needed

In the auto modes a risky action may be refused outright instead of turned into
a prompt, so no signal fires. The agents are told: if an action you need is
blocked or needs approval, `report needs-you` and say what was blocked. See
[how-runs-work.md](how-runs-work.md) for the signals that catch the rest.

## Servers and tokens

`serve.hosts` defaults to loopback only. The server requires a bearer token,
stored in `serve.token` in the state directory and created by
`cronbot install`. Binding other interfaces exposes that API to your network;
only do so deliberately.
