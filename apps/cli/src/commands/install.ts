import { chmodSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { paths } from '@cronbot/core';
import { getPlatform } from '@cronbot/platform';
import { ensureToken } from '@cronbot/server';
import { cliEntry, doubleQuote, runCommands, shimPath } from './service.js';
import type { Register } from './types.js';

/** The environment embedded in service files: only where cronbot's own dirs were redirected. Never secrets. */
function serviceEnv(vars: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['CRONBOT_CONFIG_DIR', 'CRONBOT_STATE_DIR']) {
    const v = vars[k];
    if (v) out[k] = v;
  }
  return out;
}

function writeFile(path: string, contents: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(path, mode);
}

/** Point `link` at `target`, replacing a symlink but never a real file. */
function symlinkAlias(link: string, target: string): void {
  mkdirSync(dirname(link), { recursive: true });
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    stat = undefined;
  }
  if (stat) {
    if (!stat.isSymbolicLink())
      throw new Error(`${link} exists and is not a symlink; not replacing it`);
    rmSync(link);
  }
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
      writeFile(shim, `#!/bin/sh\nexec ${doubleQuote(node)} ${doubleQuote(entry)} "$@"\n`, 0o755);
      env.out(`wrote ${shim}\n`);

      ensureToken();
      env.out(`token: ${paths().token}\n`);

      const platform = getPlatform();
      const files = platform.serviceFiles({
        nodePath: node,
        cliPath: entry,
        stateDir: paths().stateDir,
        env: serviceEnv(env.vars),
      });
      for (const f of files) {
        writeFile(f.path, f.contents);
        env.out(`wrote ${f.path}\n`);
      }

      if (o.alias) {
        const link = join(homedir(), '.local', 'bin', o.alias);
        symlinkAlias(link, shim);
        env.out(`linked ${link} -> ${shim}\n`);
      }

      runCommands(env, platform.installCommands(files), (cmd) => cmd.includes('bootout'));
      env.out(`installed. If the server needs a restart: ${platform.restartHint()}\n`);
    });
};
