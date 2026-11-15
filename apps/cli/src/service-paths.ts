import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { paths } from '@cronbot/core';
import type { ServiceOptions } from '@cronbot/platform';

/** The absolute path of the CLI entry that is running (`dist/main.js`, or `src/main.ts` in dev). */
export function cliEntry(): string {
  const entry = process.argv[1] ?? '';
  try {
    return realpathSync(resolve(entry));
  } catch {
    return resolve(entry);
  }
}

/**
 * The environment embedded in service files and exported by the shim: the
 * state and config dirs resolved now, absolute. launchd/systemd and agents
 * started by hc see neither CRONBOT_* overrides nor XDG variables from this
 * shell, so without these they would use different dirs (another token,
 * another port). Never secrets.
 */
export function pinnedDirs(): Record<string, string> {
  return { CRONBOT_STATE_DIR: paths().stateDir, CRONBOT_CONFIG_DIR: paths().configDir };
}

/** What `cronbot install` writes the service with, and what doctor checks it against. */
export function serviceOptions(): ServiceOptions {
  return {
    nodePath: process.execPath,
    cliPath: cliEntry(),
    stateDir: paths().stateDir,
    env: pinnedDirs(),
  };
}
