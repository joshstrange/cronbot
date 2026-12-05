import { type AgentName, Invalid, isAtLeastAsStrict } from '@cronbot/core';
import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { TrustedDir } from './types.js';

/** Quotes a word for sh, leaving plain words bare. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * The environment every agent starts with: the run id, then any `env` the
 * caller pins. hc starts the program from Herdr's environment, so nothing of
 * the caller's own environment reaches the agent otherwise. It is handed to hc
 * beside argv, never as an `env K=V` prefix: Herdr names a terminal's agent
 * after the program it starts, and would see "env" instead of the agent.
 */
export function agentEnv(runId: string, env: Record<string, string> = {}): Record<string, string> {
  return { CRONBOT_RUN: runId, ...env };
}

/** The shell command an agent's stop / waiting signal runs. Its payload arrives on stdin. */
export function reportCommand(cronbotBin: string, runId: string): string {
  return `${cronbotBin} report --if-unreported --run ${shellQuote(runId)} --hook-stdin`;
}

/**
 * Throws Invalid unless `mode` is one of the agent's modes and no looser than
 * the configured one. Job modes are checked at create/edit; this is the last
 * line of defence before an agent starts.
 */
export function checkMode(agent: AgentName, mode: string, configured: string): void {
  if (!isAtLeastAsStrict(agent, mode, configured)) {
    throw new Invalid(
      `${agent} permission mode "${mode}" is looser than the configured "${configured}"; ` +
        'a job may only tighten permissions',
    );
  }
}

function realpathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True when `cwd`, or its realpath, is one of the trusted keys. */
export function matchesTrusted(cwd: string, trusted: (key: string) => boolean): boolean {
  if (trusted(cwd)) return true;
  const real = realpathOrNull(cwd);
  return real !== null && real !== cwd && trusted(real);
}

/**
 * Trusted entries reduced to directories that exist, one per realpath (the
 * first seen wins), most recently used first, then by name.
 */
export function listTrusted(entries: Iterable<TrustedDir>): TrustedDir[] {
  const seen = new Set<string>();
  const rows: TrustedDir[] = [];
  for (const entry of entries) {
    if (!isDir(entry.path)) continue;
    const real = realpathOrNull(entry.path);
    if (real === null || seen.has(real)) continue;
    seen.add(real);
    rows.push(entry);
  }
  const name = (p: string) => (basename(p) || p).toLowerCase();
  return rows.sort(
    (a, b) =>
      Number(a.last_used_ms === null) - Number(b.last_used_ms === null) ||
      (b.last_used_ms ?? 0) - (a.last_used_ms ?? 0) ||
      name(a.path).localeCompare(name(b.path)),
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON.parse, or undefined for anything that isn't JSON. */
export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}
