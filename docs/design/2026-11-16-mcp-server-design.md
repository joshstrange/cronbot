# MCP server (piece 3)

## Intent

Agents should be able to see what is scheduled and schedule a follow-up
session themselves, without their host having to wrap cronbot's REST API in
its own tools. The daemon gains an MCP endpoint on the port it already
serves. It uses the same store, the same validation and the same token as
`/v1`.

The first client is a chat hub that today hand-writes two tools, list and
add, on top of the claude-reminders compatible API. Once this ships, that
hub drops its own tools and connects to cronbot's MCP server instead. Later
clients are Claude Code on the same machine, and claude.ai in piece 4.

## Goals

- `POST /mcp` on the daemon, served by every listener in `serve.hosts`, on
  `serve.port`. It speaks MCP over Streamable HTTP.
- Two tools, `list_jobs` and `add_job`, which are enough for "what am I
  following up on?" and "come back to this on Tuesday".
- Jobs created over MCP with the bearer token run on schedule like any other
  job: they are `pending`, not `awaiting_approval`.
- A `docs/mcp.md` that explains how to connect a client.

## Non-goals (this piece)

- Tools to edit, delete, mark done, snooze or run now. The web UI and the CLI
  do those.
- An approve action and OAuth. Both belong to piece 4.
- A stdio `cronbot mcp` command, and tokens per client.
- Removing the claude-reminders compatible API. Other clients still use it.

## Anti-goals

- **An agent that can quietly unschedule something the user relies on.**
  That is why there is no delete tool and no edit tool.
- **Wide tool schemas.** A model doesn't choose among optional parameters; it
  fills them all in. `add_job` has six fields, three of them required, and
  everything else stays at the job defaults. That means no `agent`,
  `permission_mode`, `workspace`, `label`, `until` or `preset`.
- **MCP rules drifting from `/v1`.** A job that `POST /v1/jobs` would refuse
  must also be refused over MCP, with the same reason. Anything `/v1` accepts
  within the MCP field set must also be accepted.
- **Trust decided by network address.** See Trust below.

## Constraints

- Node ≥ 24, ESM, Hono. This is the daemon's existing stack.
- The public repo carries no personal data. The hygiene test enforces it, so
  docs and tool text describe a generic "chat hub" or "client".
- MCP's Streamable HTTP transport requires servers to validate `Origin` to
  stop DNS rebinding. The existing `authenticate` middleware refuses a foreign
  `Origin`, but it compares against the request's own `Host`, so on its own
  that does not stop rebinding: a rebound page's `Origin` and `Host` agree.
  What protects `/mcp` is that it needs the bearer token, which a rebound page
  never has. (Correction added before the first public release.)

## Approaches

|     | Approach                                                        | Trade-off                                                                            |              |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------ |
| A   | `/mcp` route inside the daemon, calling `ctx.jobs` directly     | One process, one port, one token. Shares the `/v1` code paths.                       | **Picked**   |
| B   | Separate `cronbot mcp` stdio process that calls `/v1` over HTTP | Works for local Claude Code, but a remote hub can't spawn a process on this machine. | Later, maybe |
| C   | Generate tools from the `/v1` OpenAPI surface                   | Every flag becomes an optional parameter, which runs into the wide-schema anti-goal. | Dropped      |

**Trust.** Decided: requests to the daemon's own listeners need no
approval, and only piece 4's public endpoint will.

## Design

### Endpoint

- `POST /mcp` runs stateless: no `Mcp-Session-Id`, and each request stands
  alone. This uses the MCP TypeScript SDK (`@modelcontextprotocol/sdk`) and its
  web-standard Streamable HTTP server transport, which takes a Fetch `Request`
  and returns a `Response`, so it fits a Hono route directly. The server
  answers with JSON responses, not SSE streams; nothing here streams.
- `GET /mcp` and `DELETE /mcp` answer 405. A stateless server has no stream to
  open and no session to end.
- Authentication: the request must carry the bearer token. The existing
  `authenticate` middleware runs first, as for `/v1`. A signed-in browser
  session is refused on `/mcp` with 401 "a bearer token is required". The web
  UI never needs this endpoint, and refusing it keeps cookie-borne requests
  off the write path.
- The `serverInfo` sent during the MCP handshake is `{ name: "cronbot", version: <package version> }`. The `instructions`
  string is one or two sentences: each job starts a coding-agent session on
  this machine at a set time, so schedule one only when the user asks.

### Tools

**`list_jobs`**

- Input: `{ all?: boolean }`, with `additionalProperties: false`.
- Annotations: `readOnlyHint: true`.
- Reads `ctx.jobs.list({ all })`, decorated as `/v1/jobs` decorates it.
- Output is one text block:
  - one block only: some clients read just the first text block, so the
    whole output goes in a single block;
  - one entry per job with its label and id, the text, when it next runs (the
    resolved instant in the job's zone plus the relative phrase), and its cwd;
  - "repeats every …" for a series;
  - its status when it isn't `pending`;
  - a warning line when `derived.cwd_trusted` is false (the job will stop on
    a trust prompt);
  - "Nothing scheduled." when the list is empty;
  - at the end, "Directories a job can open in (pass one as `cwd`)", taken
    from the same source as `GET /v1/options` and capped at 12, with "…and N
    more".
- For a job with a snoozed occurrence, "next runs" uses
  `derived.next_fire_instant`, not the series due.

**`add_job`**

- Input, with `additionalProperties: false`:

  | Field     | Required         | Meaning                                        |
  | --------- | ---------------- | ---------------------------------------------- |
  | `text`    | yes              | The ask, in one line                           |
  | `cwd`     | yes              | Absolute path                                  |
  | `context` | yes              | The brief for an agent that has no memory      |
  | `in`      | one of `in`/`at` | Duration: `30m`, `6h`, `3d`, `2w`, `1mo`, `1y` |
  | `at`      | one of `in`/`at` | `YYYY-MM-DD`, `YYYY-MM-DD HH:MM`, or `HH:MM`   |
  | `every`   | no               | Repeat interval, at least 1h                   |

- Annotations: `readOnlyHint: false`, `destructiveHint: false`,
  `idempotentHint: false`, `openWorldHint: false`.
- Maps onto `CreateJob` and calls the same create path as `POST /v1/jobs`,
  sharing one validation function. `readCreate`'s checks move into a function
  both routes call: exactly one of `at`/`in`, text not blank, cwd present.
- `origin` is `{ tool: "mcp" }`. Stateless requests don't know the client's
  name from the earlier handshake, so the origin doesn't include one.
- Success output is text:
  - "Scheduled: <label> (<id>)";
  - "It runs <instant> (<relative>) in <cwd>.";
  - "Repeats every …" for a series;
  - each warning;
  - a closing line: "Tell the user the resolved date and time, so a misread
    surfaces now."
- Failure handling:
  - A validation failure or any `CronbotError` comes back as a tool result
    with `isError: true`. Its text says what was wrong and what to pass
    instead, written for a model that will retry. When the cause is the
    missing time, the text says to resolve phrases like "next Tuesday" into
    `in` or `at` itself.
  - A busy store (423) says to retry shortly.
  - Only protocol faults (bad JSON-RPC, unknown tool) come back as JSON-RPC
    errors.

Tool descriptions carry over the client's proven wording, made generic:

- a job opens a coding-agent session at the given time, in `cwd`, already
  reading the brief in `context`;
- `context` must stand alone because that agent remembers nothing;
- the model resolves the time itself;
- `cwd` must be a directory the listing showed;
- schedule only when the user asks.

### Trust

- A job created through `/mcp` with the bearer token is `pending`.
- **Trust follows the credential, not the source address.** Piece 4's
  deployment puts a reverse proxy on another tailnet machine in front of the
  daemon. Its requests arrive from a tailnet address, so a rule like "tailnet
  IP means trusted" would trust the public internet.
- Piece 4 authenticates claude.ai with OAuth, and jobs created that way start
  in `awaiting_approval`, as the foundation design requires.
- Piece 3 adds no code for piece 4. It records the rule here and in
  `docs/mcp.md`, and pins it with a test that a bearer-token `add_job` creates
  a `pending` job whose `origin.tool` is `mcp`.

### Where the code goes

- `packages/server/src/mcp/tools.ts`: tool definitions, input parsing and the
  text output. These are pure functions over `Ctx`, testable without HTTP.
- `packages/server/src/routes/mcp.ts`: mounts `/mcp` and wires the SDK
  server to the tools.
- `packages/server/src/routes/jobs.ts`: the shared create validation is
  extracted here.
- `docs/architecture.md` and `test/boundaries.test.ts`: both currently
  reserve a `packages/mcp` built on `@cronbot/client`. Update them to say the
  MCP server lives in `packages/server`, beside the `/v1` routes it shares
  validation with. This is a builder call: a separate client package would
  reach the store through HTTP and duplicate the create rules.
- `docs/mcp.md`: how to connect, the two tools, and the trust rule.
  - Claude Code example:
    `claude mcp add --transport http cronbot http://127.0.0.1:<port>/mcp --header "Authorization: Bearer <token>"`
  - A remote client uses the tailnet address the daemon binds to.
  - The token comes from the token file.

## Review focus

The likeliest inputs to bite a user:

- **Both `in` and `at`, or neither.** Refused with text that tells the model
  what to pass.
- **A relative phrase** ("next tuesday") in `at`. Refused with the `at`
  format and a pointer to `in`.
- **A `cwd` that isn't trusted.** The job is created, as `/v1` does, and the
  warning is in the result text.
- **A `cwd` that doesn't exist.** Refused, as `/v1` refuses it (core's
  `checkCwd`). The text tells the model to pick a directory from
  `list_jobs`.
- **`every` under an hour.** Refused with the same message `/v1` gives.
- **A request without the token, or with a foreign `Origin`.** 401 or 403,
  before any MCP handling.

## Left to the builder

- **The SDK.** The exact transport class and SDK version. If the web-standard
  transport isn't in a current release, bridge the Node transport through
  `@hono/node-server`'s raw request and response.
- **Text layout.** The exact wording and layout of the output text, within
  the content listed above.
- **Tests.** Whether tests drive the tools through the SDK's in-memory client
  or through real HTTP; at least one test must go through HTTP with auth.
