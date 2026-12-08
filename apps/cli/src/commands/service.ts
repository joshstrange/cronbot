import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { paths } from '@cronbot/core';
import type { Env } from '../env.js';

/** Install and uninstall do nothing but print the platform commands when this is "1". */
export function isDryInstall(env: Env): boolean {
  return env.vars['CRONBOT_DRY_INSTALL'] === '1';
}

/** `<state>/bin/cronbot`: the shim that agents' hooks and briefs run. */
export function shimPath(): string {
  return join(paths().binDir, 'cronbot');
}

/** A word for sh inside double quotes. */
export function doubleQuote(word: string): string {
  return `"${word.replace(/[\\"$`]/g, '\\$&')}"`;
}

/**
 * Print each command as `$ argv` and, unless this is a dry install, run it.
 * With `tolerant`, a failing command is reported but does not stop the rest:
 * `bootout` of a service that is not loaded fails by design.
 */
export function runCommands(
  env: Env,
  commands: string[][],
  tolerant: (cmd: string[]) => boolean,
): void {
  if (isDryInstall(env)) env.out('dry run: commands are shown, not executed\n');
  for (const cmd of commands) {
    env.out(`$ ${cmd.join(' ')}\n`);
    if (isDryInstall(env)) continue;
    const [file, ...args] = cmd;
    if (!file) continue;
    const res = spawnSync(file, args, { stdio: 'ignore', timeout: 20_000 });
    if (res.error || res.status !== 0) {
      const why = res.error ? res.error.message : `exit ${String(res.status)}`;
      if (!tolerant(cmd)) throw new Error(`${cmd.join(' ')} failed: ${why}`);
    }
  }
}

/**
 * Wait until the stopped service is really gone. `launchctl bootout` returns
 * while the old daemon is still shutting down, and a `bootstrap` in that window
 * fails with "5: Input/output error". The default outlasts the service's 30 s
 * ExitTimeOut, after which launchd kills it. True when it is gone.
 */
export async function waitUntilUnloaded(
  loaded: () => Promise<boolean>,
  timeoutMs = 35_000,
  pollMs = 100,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (await loaded()) {
    if (Date.now() >= deadline) return false;
    await new Promise((done) => setTimeout(done, pollMs));
  }
  return true;
}
