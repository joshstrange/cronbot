#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import { ApiError, ApiUnavailable } from '@cronbot/client';
import { getPlatform } from '@cronbot/platform';
import { commands } from './commands/index.js';
import { ReportNotQueued } from './commands/report.js';
import { type Env, realEnv } from './env.js';
import { VERSION } from './version.js';

function restartHint(): string {
  try {
    return getPlatform().restartHint();
  } catch {
    return 'cronbot daemon';
  }
}

/** The one line `cronbot: ...` an error ends a command with. */
function describe(e: unknown): string {
  if (e instanceof ApiUnavailable) {
    return `the server is not running. Start it with: ${restartHint()}`;
  }
  if (e instanceof ApiError) return e.message;
  if (e instanceof ReportNotQueued) return `${describe(e.unavailable)}\ncronbot: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

export function buildProgram(env: Env): Command {
  const program = new Command('cronbot')
    .description('Schedule AI coding agents to run later, in Herdr.')
    .version(VERSION)
    .exitOverride()
    .showHelpAfterError(false);
  for (const register of commands) register(program, env);
  return program;
}

/** Run the CLI. Resolves to the exit code; never calls `process.exit`. */
export async function main(argv: string[], env: Env = realEnv()): Promise<number> {
  const program = buildProgram(env);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return typeof process.exitCode === 'number' ? process.exitCode : 0;
  } catch (e) {
    if (e instanceof CommanderError) {
      // Commander has already printed its own message (or help).
      return e.exitCode;
    }
    env.err(`cronbot: ${describe(e)}\n`);
    return 1;
  }
}

function isEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  // exitCode rather than exit(): `daemon` must stay alive on its open sockets.
  process.exitCode = await main(process.argv.slice(2));
}
