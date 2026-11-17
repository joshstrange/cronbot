import { homedir } from 'node:os';
import { basename, dirname } from 'node:path';
import type { Hono } from 'hono';
import { AGENTS, PERMISSION_ORDER, type AgentName, localTzName } from '@cronbot/core';
import { type Ctx, errorText } from '@cronbot/dispatch';
import type { CwdOption, Options, PermissionMode, WorkspaceOption } from '@cronbot/protocol';
import { route } from '../http.js';
import { nowStamp } from '../serialize.js';

/** How long one answer is reused: it reads two agent configs and asks Herdr. */
export const OPTIONS_TTL_MS = 5000;
/** The hour a date-only `at` lands on. */
export const DEFAULT_HOUR = 9;
const HERDR_TIMEOUT_MS = 5000;

type TrustedDir = ReturnType<ReturnType<Ctx['agents']>['trustedDirs']>[number];

/** level 1 → `name`, level 2 → `parent/name`, 0 → the whole path. */
function short(path: string, level: number): string {
  if (level === 0) return path;
  const parts = path.split('/').filter(Boolean);
  return parts.slice(-level).join('/') || path;
}

function homeRelative(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * Give every row a `display` no other row shares. Basenames collide in
 * practice (two vaults both called `Main`), and a picker with two identical
 * rows is worse than a long one: the wrong directory means the job degrades
 * instead of running. Only the rows that collide are widened.
 */
export function labelCwds(dirs: TrustedDir[]): CwdOption[] {
  const rows = dirs.map((d) => {
    const trimmed = d.path.replace(/\/+$/, '') || d.path;
    return {
      path: d.path,
      name: basename(trimmed) || d.path,
      parent: basename(dirname(trimmed)),
      last_used_ms: d.last_used_ms,
      display: undefined as string | undefined,
    };
  });
  for (const level of [1, 2, 0]) {
    const counts = new Map<string, number>();
    for (const r of rows)
      counts.set(short(r.path, level), (counts.get(short(r.path, level)) ?? 0) + 1);
    for (const r of rows) {
      const key = short(r.path, level);
      if (r.display === undefined && counts.get(key) === 1) {
        r.display = level ? key : homeRelative(r.path);
      }
    }
  }
  return rows.map((r) => ({ ...r, display: r.display ?? homeRelative(r.path) }));
}

function trustedCwds(ctx: Ctx, agent: AgentName): CwdOption[] {
  try {
    return labelCwds(ctx.agents(agent).trustedDirs());
  } catch (e) {
    ctx.log(`options: cannot list ${agent} trusted dirs: ${errorText(e)}`);
    return [];
  }
}

/** The directories a job can open in: the default agent's trusted ones. */
export function jobCwds(ctx: Ctx): CwdOption[] {
  return trustedCwds(ctx, ctx.config.default_agent);
}

/**
 * Herdr spaces on this machine. A closed window is still a 200 with the
 * default workspace: dispatch makes any space it cannot find, and its answer
 * to a closed window is to defer, so it must not stop anyone creating a job.
 */
async function workspaces(ctx: Ctx): Promise<{ rows: WorkspaceOption[]; status: string }> {
  const fallback: WorkspaceOption = {
    label: ctx.config.default_workspace,
    workspace_id: null,
    default: true,
  };
  let spaces;
  try {
    spaces = await ctx.herdr.spaces(HERDR_TIMEOUT_MS);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return { rows: [fallback], status: typeof code === 'string' && code ? code : 'unreachable' };
  }
  const rows: WorkspaceOption[] = [];
  for (const sp of spaces) {
    if (sp.machine || typeof sp.name !== 'string') continue;
    rows.push({
      label: sp.name,
      workspace_id: sp.id,
      default: sp.name === ctx.config.default_workspace,
    });
  }
  if (!rows.some((w) => w.default)) rows.unshift(fallback);
  return { rows, status: 'ok' };
}

/** Modes a job may use for `agent`: strictest first, up to and including the configured one. */
function allowedModes(ctx: Ctx, agent: AgentName): PermissionMode[] {
  const order: readonly PermissionMode[] = PERMISSION_ORDER[agent];
  const configured: PermissionMode = ctx.config.agents[agent].permission_mode;
  const at = order.indexOf(configured);
  if (at < 0) {
    // Config validation rules this out. Were it to happen, how strict the mode
    // is cannot be told, so offer only the mode the job would get anyway.
    ctx.log(`options: ${agent} permission_mode "${configured}" is not in PERMISSION_ORDER`);
    return [configured];
  }
  return order.slice(0, at + 1);
}

async function build(ctx: Ctx): Promise<Options> {
  const cwds = Object.fromEntries(AGENTS.map((a) => [a, trustedCwds(ctx, a)])) as Record<
    AgentName,
    CwdOption[]
  >;
  const { rows, status } = await workspaces(ctx);
  return {
    cwds,
    workspaces: rows,
    workspaces_status: status,
    defaults: {
      workspace: ctx.config.default_workspace,
      agent: ctx.config.default_agent,
      cwd: cwds[ctx.config.default_agent][0]?.path ?? null,
      hour: DEFAULT_HOUR,
    },
    permission_modes: {
      claude: allowedModes(ctx, 'claude'),
      codex: allowedModes(ctx, 'codex'),
    },
    default_permission_mode: {
      claude: ctx.config.agents.claude.permission_mode,
      codex: ctx.config.agents.codex.permission_mode,
    },
    host_tz: localTzName(),
    now: nowStamp(ctx),
  };
}

export function optionsRoutes(app: Hono, ctx: Ctx): void {
  let cache: { at: number; value: Options } | null = null;
  route(app, '/v1/options', {
    GET: async (c) => {
      const now = performance.now();
      if (cache === null || now - cache.at >= OPTIONS_TTL_MS) {
        cache = { at: now, value: await build(ctx) };
      }
      return c.json(cache.value);
    },
  });
}
