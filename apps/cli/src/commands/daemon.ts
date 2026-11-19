import { type Ctx, makeCtx } from '@cronbot/dispatch';
import { setupPath } from '@cronbot/platform';
import { runDaemon } from '../daemon/daemon.js';
import { webDir } from '../daemon/web-dir.js';
import { VERSION } from '../version.js';
import type { Register } from './types.js';

/**
 * Start the daemon. Resolves after the first bind attempt, bound or not; its
 * servers and worker keep the process alive.
 */
export async function startDaemon(name: string): Promise<void> {
  setupPath();
  const ctx: Ctx = makeCtx();
  const log = (message: string): void => {
    ctx.log(message);
    process.stderr.write(`cronbot ${name}: ${message}\n`);
  };
  await runDaemon({ ctx, webDir: webDir(), log, version: VERSION });
}

export const daemon: Register = (program) => {
  program
    .command('daemon')
    .description('run the scheduler, API and web UI (the service entry point)')
    .action(() => startDaemon('daemon'));
};
