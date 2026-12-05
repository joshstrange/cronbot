import { existsSync, realpathSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { DateTime } from 'luxon';
import {
  type AgentName,
  type Config,
  type Db,
  JobStore,
  loadConfig,
  log,
  openDb,
  paths,
  RunStore,
} from '@cronbot/core';
import { type AgentAdapter, getAdapter } from '@cronbot/agents';
import { herdr } from '@cronbot/herdr';
import { getPlatform, type Platform } from '@cronbot/platform';
import { ensureInbox } from './inbox.js';

export type Herdr = typeof herdr;

/** Everything a dispatch step needs, wired once by `makeCtx`. */
export interface Ctx {
  config: Config;
  jobs: JobStore;
  runs: RunStore;
  herdr: Herdr;
  platform: Platform;
  agents: (name: AgentName) => AgentAdapter;
  /** A shell command prefix that runs cronbot (see `resolveCronbotBin`). */
  cronbotBin: string;
  log: (message: string) => void;
  /** The store both `jobs` and `runs` are built on, for callers that need it directly. */
  db: Db;
  /** The clock the stores use; also the default `now` for a tick or a fire. */
  clock: () => DateTime;
  /** The cronbot skill's SKILL.md, which an ask's brief points its agent at. */
  skillPath?: string | null;
}

/** A word for sh inside double quotes, so it survives spaces and quotes in paths. */
function doubleQuote(word: string): string {
  return `"${word.replace(/[\\"$`]/g, '\\$&')}"`;
}

function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The command prefix that runs cronbot from inside an agent's shell: the
 * installed shim `<state>/bin/cronbot` when it exists, otherwise this very
 * node and CLI entry, so dispatch works before (or without) `cronbot install`.
 */
export function resolveCronbotBin(entry: string | undefined = process.argv[1]): string {
  const shim = join(paths().binDir, 'cronbot');
  if (existsSync(shim)) return /^[A-Za-z0-9_@%+=:,./-]+$/.test(shim) ? shim : doubleQuote(shim);
  const node = doubleQuote(process.execPath);
  return entry ? `${node} ${doubleQuote(realpathOr(resolvePath(entry)))}` : node;
}

/**
 * Build the dispatch context from the real config, store, Herdr, platform
 * and agent adapters. Anything passed in replaces its default; tests pass
 * a temp store, a fixed clock and a recording platform.
 */
export function makeCtx(overrides: Partial<Ctx> = {}): Ctx {
  const config = overrides.config ?? loadConfig();
  const clock = overrides.clock ?? (() => DateTime.now());
  const agents = overrides.agents ?? ((name: AgentName) => getAdapter(name, config));
  const db = overrides.db ?? openDb();
  const jobs =
    overrides.jobs ?? new JobStore(db, clock, config, (agent, cwd) => agents(agent).isTrusted(cwd));
  try {
    ensureInbox();
  } catch {
    // Launch makes it again, and says so if it can't.
  }
  return {
    config,
    jobs,
    runs: overrides.runs ?? new RunStore(db, clock),
    herdr: overrides.herdr ?? herdr,
    platform: overrides.platform ?? getPlatform(),
    agents,
    cronbotBin: overrides.cronbotBin ?? resolveCronbotBin(),
    log: overrides.log ?? ((message: string) => log(message)),
    db,
    clock,
    skillPath: overrides.skillPath ?? null,
  };
}
