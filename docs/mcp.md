# MCP server

The daemon speaks MCP, so a chat client can see what you have scheduled and add
a follow-up for you. It is a single endpoint on the port the daemon already
serves (7477 by default).

## What it is

`POST /mcp`, using the Streamable HTTP transport, stateless, with JSON
responses. There are no sessions (no `Mcp-Session-Id`) and no event streams.
`GET /mcp` and `DELETE /mcp` answer 405.

## Authentication

`/mcp` accepts only the bearer token from the token file (`serve.token` in the
state directory; see [configuration.md](configuration.md#servers-tokens-and-the-web-ui)).
A web UI session cookie is refused with 401 `a bearer token is required`.

## Connecting

Claude Code:

```sh
claude mcp add --transport http cronbot http://127.0.0.1:<port>/mcp \
  --header "Authorization: Bearer <token>"
```

A client on another machine uses an address listed in `serve.hosts` instead of
`127.0.0.1`. The daemon has no TLS, so use a private network such as Tailscale.

## The two tools

| Tool | What it does | Fields |
|---|---|---|
| `list_jobs` | Lists what is scheduled, with when each runs and where. Ends with the directories a job can open in. Read-only. | `all` (boolean, optional): include finished and failed jobs. The default is what is still coming. |
| `add_job` | Schedules a future coding-agent session. At the given time it opens on your machine in `cwd`, reading `context`. | `text` (required): the ask, in one line. `cwd` (required): the absolute directory the session opens in; use one `list_jobs` showed. `context` (required): a brief that stands alone, because the future agent has no memory of the conversation. `in`: a duration from now (`30m`, `6h`, `3d`, `2w`, `1mo`, `1y`). `at`: an absolute time (`YYYY-MM-DD`, `YYYY-MM-DD HH:MM`, or `HH:MM` for later today). `every`: repeat this often, at least `1h`. |

Give exactly one of `in` or `at`; a bare date runs at 09:00. `add_job` accepts
no other fields. It validates exactly as `POST /v1/jobs` does, and the job it
creates is `pending` with an origin of `{ "tool": "mcp" }`.

Each tool returns its whole output as one text block. A validation failure or a
cronbot error comes back as a tool result with `isError: true`, so the client
can read the message and correct the call; only protocol faults are JSON-RPC
errors.

## What is deliberately missing

There are no tools to edit, delete, mark done, snooze or run a job now. The web
UI and the CLI do those.

## Trust

A job created with the bearer token runs on schedule. Trust follows the
credential, not the network address: anyone holding the token can schedule a
session on your machine, wherever they connect from. A future OAuth endpoint
for remote clients will create jobs in `awaiting_approval`, which never run
until you approve them locally.
