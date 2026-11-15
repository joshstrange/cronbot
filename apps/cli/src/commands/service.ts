import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { paths } from '@cronbot/core';
import type { Platform, ServiceOptions } from '@cronbot/platform';
import type { Env } from '../env.js';

/** Install and uninstall do nothing but print the platform commands when this is "1". */
export function isDryInstall(env: Env): boolean {
  return env.vars['CRONBOT_DRY_INSTALL'] === '1';
}

/** `<state>/bin/cronbot`: the shim that agents' hooks and briefs run. */
export function shimPath(): string {
  return join(paths().binDir, 'cronbot');
}

/** `~/.local/bin/<name>`, where `install --alias` links a second name for the shim. */
export function aliasPath(name: string): string {
  return join(homedir(), '.local', 'bin', name);
}

/**
 * What is at `link` now: nothing, a symlink to `target` (as written, and
 * resolved against the link's dir), a dangling symlink, or something else.
 */
export function linkState(
  link: string,
  target: string,
): { kind: 'none' | 'ours' | 'dangling' | 'other'; points?: string } {
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    return { kind: 'none' };
  }
  if (!stat.isSymbolicLink()) return { kind: 'other' };
  const points = readlinkSync(link);
  if (resolve(dirname(link), points) === resolve(target)) return { kind: 'ours', points };
  return { kind: existsSync(link) ? 'other' : 'dangling', points };
}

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
 * Stop and remove the piece-1 `serve` and `tick` services when their files
 * are still installed. Their stop commands fail when nothing is loaded, so
 * failures are reported and passed over.
 */
export function removeLegacyServices(env: Env, platform: Platform): void {
  const found = platform.legacyServicePaths().filter((p) => existsSync(p));
  if (found.length === 0) return;
  runCommands(env, platform.legacyUninstallCommands(), () => true);
  for (const p of found) rmSync(p, { force: true });
  env.out('removed the old serve and tick services\n');
}
