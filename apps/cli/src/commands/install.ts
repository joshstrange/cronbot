import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ensureStateDir, paths } from '@cronbot/core';
import { getPlatform } from '@cronbot/platform';
import { ensureToken } from '@cronbot/server';
import { doubleQuote, runCommands, shimPath } from './service.js';
import { pinnedDirs, serviceOptions } from '../service-paths.js';
import type { Register } from './types.js';

function writeFile(path: string, contents: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(path, mode);
}

export const install: Register = (program, env) => {
  program
    .command('install')
    .description('write the shim and the daemon service, create the token, start the daemon')
    .action(() => {
      ensureStateDir();
      const options = serviceOptions();
      const node = options.nodePath;
      const entry = options.cliPath;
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
      const files = platform.serviceFiles(options);
      for (const f of files) {
        writeFile(f.path, f.contents);
        env.out(`wrote ${f.path}\n`);
      }

      runCommands(env, platform.installCommands(files), (cmd) => cmd.includes('bootout'));
      env.out(`installed. If the server needs a restart: ${platform.restartHint()}\n`);
    });
};
