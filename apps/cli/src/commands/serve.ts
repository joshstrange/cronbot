import { makeCtx } from '@cronbot/dispatch';
import { setupPath } from '@cronbot/platform';
import { serve as startServer } from '@cronbot/server';
import type { Register } from './types.js';

export const serve: Register = (program) => {
  program
    .command('serve')
    .description('run the HTTP server (the service entry point)')
    .action(async () => {
      setupPath();
      // Resolves once listening; the open servers keep the process alive.
      await startServer(makeCtx());
    });
};
