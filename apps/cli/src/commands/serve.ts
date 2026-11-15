import { startDaemon } from './daemon.js';
import type { Register } from './types.js';

/** Deprecated for one release (spec §4.1): the daemon now serves and ticks. */
export const serve: Register = (program) => {
  program
    .command('serve')
    .description('deprecated: runs cronbot daemon')
    .action(async () => {
      process.stderr.write('cronbot serve is deprecated; running cronbot daemon\n');
      await startDaemon('daemon');
    });
};
