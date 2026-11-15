# Architecture

cronbot is an npm-workspaces monorepo of small TypeScript packages. Only
`apps/cli` is published, under the npm name `cronbot`; its `build:publish`
bundles the private `@cronbot/*` packages with tsup and keeps real npm
dependencies external.

## Processes

```
  cronbot CLI ──┐
  other clients ┤  HTTP /v1 + bearer token
  agents ───────┘ ───────────────────────────►  cronbot serve ─┐
                                                               ▼
                                       core (domain + store) ── cronbot.db (SQLite, WAL)
                                                               ▲
  every 60 s ──► cronbot tick (dispatcher) ────────────────────┘  direct, no HTTP
                     │
                     ├─ agent adapters:    claude | codex
                     ├─ platform adapters: launchd | systemd, notifications
                     └─ Herdr (hc + herdr-app)
```

- `cronbot serve` is the HTTP API, a resident service.
- `cronbot tick` is the dispatcher, run every minute by the platform scheduler.
  It uses the core library directly, so a crashed server never stops a job from
  firing.
- Every other CLI command is a thin client of the HTTP API.

## Packages

| Package | Role |
|---|---|
| `packages/core` | errors, paths, config, time, ids, SQLite store, jobs, runs, log. Every domain rule lives here once. |
| `packages/protocol` | zod schemas and TS types for every HTTP request and response. Browser-safe. |
| `packages/client` | typed fetch client over protocol. Browser-safe. |
| `packages/herdr` | wrappers for the `hc` command and `herdr-app`. |
| `packages/agents` | the Claude Code and Codex adapters: launch arguments, hook wiring, trust checks. |
| `packages/platform` | launchd and systemd, desktop notifications, PATH repair. |
| `packages/dispatch` | brief, launch, promote, degrade, tick, fire, applying reports, the report mailbox. |
| `packages/server` | the Hono app: routes, optional claude-reminders compatibility, listen. |
| `packages/testkit` | private, test-only: temp state, stub `hc`, stub Herdr app, stub agent. |
| `apps/cli` | the `cronbot` command. Wires everything together. |

## Dependency rules

Enforced by `test/boundaries.test.ts`, which reads every workspace's
`package.json` and scans `src/**/*.ts` imports. A package may import only:

| Package | May depend on |
|---|---|
| core, protocol, herdr, platform | nothing internal |
| client | protocol |
| agents | core |
| dispatch | core, protocol, herdr, agents, platform |
| server | core, protocol, dispatch |
| testkit | core |
| apps/cli | everything above |
| apps/web (planned) | client, protocol |
| packages/mcp (planned) | client, protocol |
| packages/auth (planned) | core |

`dispatch` depends on `protocol` for one reason: the report mailbox checks
each queued report against protocol's `ReportSchema`, the same schema the HTTP
route uses. protocol depends only on zod, so this adds no cycle.

`protocol` and `client` must stay browser-safe: no `node:` imports, no
Node-only dependencies. Nothing imports another package's `src/*` path; each
package's single public entry is `src/index.ts`, through `exports`.

## Where later pieces slot in

These are not built yet. Their dependency rows exist now so the rule exists
before the code.

- **`apps/web`**: a static single-page app built on `@cronbot/client`, served by
  `server` under `/ui`.
- **`packages/mcp`**: MCP tools defined over `@cronbot/client`, mounted by
  `server` at `/mcp` and runnable over stdio as `cronbot mcp`.
- **`packages/auth`**: OAuth for remote MCP access. Jobs created over a remote
  channel will start in an `awaiting_approval` status and never run until the
  user approves them locally. The status value is reserved, and each job records
  its `origin`, but nothing acts on it yet. The "remote" decision must be derived
  on the server from the transport, never from a client-supplied `origin`.

## Build and test

`npm run build` is `tsc --build` over project references. `npm test` builds, runs
the repo-wide tests in `test/` (boundaries, hygiene) and then every workspace's
own tests. Tests run against temporary config and state directories and cannot
touch the real ones (`CRONBOT_CONFIG_DIR`, `CRONBOT_STATE_DIR`).

The publish bundle is made by `npm run build:publish --workspace apps/cli`. It
is deliberately **not minified**: core's errors read `new.target.name`.
