import type { Command } from 'commander';
import type { Env } from '../env.js';

/** One command per module: it adds itself to the program. Tasks that add commands append to `commands`. */
export type Register = (program: Command, env: Env) => void;

/** Print each warning the server attached, on stderr. */
export function printWarnings(env: Env, warnings: readonly { message: string }[]): void {
  for (const w of warnings) env.err(`cronbot: warning - ${w.message}\n`);
}
