import { rmSync } from 'node:fs';
import { getPlatform } from '@cronbot/platform';
import { aliasPath, linkState, removeLegacyServices, runCommands, shimPath } from './service.js';
import type { Register } from './types.js';

export const uninstall: Register = (program, env) => {
  program
    .command('uninstall')
    .description(
      'stop the daemon (and any old serve and tick services), remove the service files, shim and remind alias (keeps the database and config)',
    )
    .action(() => {
      const platform = getPlatform();
      removeLegacyServices(env, platform);
      // The service file paths do not depend on the options.
      const files = platform.serviceFiles({ nodePath: '', cliPath: '', stateDir: '', env: {} });
      runCommands(env, platform.uninstallCommands(), () => true);
      for (const f of files) {
        rmSync(f.path, { force: true });
        env.out(`removed ${f.path}\n`);
      }
      // The alias only `install --alias` makes, and only while it is cronbot's.
      const alias = aliasPath('remind');
      if (linkState(alias, shimPath()).kind === 'ours') {
        rmSync(alias);
        env.out(`removed ${alias}\n`);
      }
      rmSync(shimPath(), { force: true });
      env.out(`removed ${shimPath()}\n`);
      env.out('kept the database and config\n');
    });
};
