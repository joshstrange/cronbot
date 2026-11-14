import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { paths } from '@cronbot/core';
import { getPlatform } from '@cronbot/platform';
import { ensureToken } from '@cronbot/server';
import { aliasPath, cliEntry, doubleQuote, linkState, runCommands, shimPath } from './service.js';
import type { Register } from './types.js';

/**
 * The environment embedded in service files and exported by the shim: the
 * state and config dirs resolved now, absolute. launchd/systemd and agents
 * started by hc see neither CRONBOT_* overrides nor XDG variables from this
 * shell, so without these they would use different dirs (another token,
 * another port). Never secrets.
 */
function pinnedDirs(): Record<string, string> {
  return { CRONBOT_STATE_DIR: paths().stateDir, CRONBOT_CONFIG_DIR: paths().configDir };
}

function writeFile(path: string, contents: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(path, mode);
}

/**
 * Point `link` at `target`. Only a link that is already ours or dangling is
 * replaced: a real file, or a symlink to another tool, is refused by name.
 */
function symlinkAlias(link: string, target: string): void {
  mkdirSync(dirname(link), { recursive: true });
  const now = linkState(link, target);
  if (now.kind === 'other') {
    throw new Error(
      now.points === undefined
        ? `${link} exists and is not a symlink; not replacing it`
        : `${link} already points at ${now.points}; not replacing it`,
    );
  }
  if (now.kind !== 'none') rmSync(link);
  symlinkSync(target, link);
}

export const install: Register = (program, env) => {
  program
    .command('install')
    .description('write the shim and service files, create the token, start the services')
    .option(
      '--alias <name>',
      'also link ~/.local/bin/<name> to cronbot (only "remind" is supported)',
    )
    .action((o: { alias?: string }) => {
      if (o.alias !== undefined && o.alias !== 'remind') {
        throw new Error(`unsupported alias "${o.alias}" (only "remind")`);
      }
      const node = process.execPath;
      const entry = cliEntry();
      const shim = shimPath();
      const exports = Object.entries(pinnedDirs())
        .map(([k, v]) => `export ${k}=${doubleQuote(v)}\n`)
        .join('');
      writeFile(
        shim,
        `#!/bin/sh\n${exports}exec ${doubleQuote(node)} ${doubleQuote(entry)} "$@"\n`,
        0o755,
      );
      env.out(`wrote ${shim}\n`);

      ensureToken();
      env.out(`token: ${paths().token}\n`);

      const platform = getPlatform();
      const files = platform.serviceFiles({
        nodePath: node,
        cliPath: entry,
        stateDir: paths().stateDir,
        env: pinnedDirs(),
      });
      for (const f of files) {
        writeFile(f.path, f.contents);
        env.out(`wrote ${f.path}\n`);
      }

      if (o.alias) {
        const link = aliasPath(o.alias);
        symlinkAlias(link, shim);
        env.out(`linked ${link} -> ${shim}\n`);
      }

      runCommands(env, platform.installCommands(files), (cmd) => cmd.includes('bootout'));
      env.out(`installed. If the server needs a restart: ${platform.restartHint()}\n`);
    });
};
