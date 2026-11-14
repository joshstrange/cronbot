import { rmSync } from 'node:fs';
import { getPlatform } from '@cronbot/platform';
import { runCommands, shimPath } from './service.js';
import type { Register } from './types.js';

export const uninstall: Register = (program, env) => {
  program
    .command('uninstall')
    .description(
      'stop the services and remove the service files and shim (keeps the database and config)',
    )
    .action(() => {
      const platform = getPlatform();
      // The service file paths do not depend on the options.
      const files = platform.serviceFiles({ nodePath: '', cliPath: '', stateDir: '', env: {} });
      runCommands(env, platform.uninstallCommands(), () => true);
      for (const f of files) {
        rmSync(f.path, { force: true });
        env.out(`removed ${f.path}\n`);
      }
      rmSync(shimPath(), { force: true });
      env.out(`removed ${shimPath()}\n`);
      env.out('kept the database and config\n');
    });
};
