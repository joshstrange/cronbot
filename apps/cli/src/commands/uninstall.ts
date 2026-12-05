import { rmSync } from 'node:fs';
import { getPlatform } from '@cronbot/platform';
import { runCommands, shimPath } from './service.js';
import { skillSource, skillTargets, unlinkSkill } from '../skill.js';
import type { Register } from './types.js';

export const uninstall: Register = (program, env) => {
  program
    .command('uninstall')
    .description(
      'stop the daemon, remove the service files, the shim and the skill links (keeps the database and config)',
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
      const source = skillSource();
      for (const t of skillTargets(env.vars)) {
        if (unlinkSkill(t.link, source)) env.out(`removed ${t.link}\n`);
      }
      rmSync(shimPath(), { force: true });
      env.out(`removed ${shimPath()}\n`);
      env.out('kept the database and config\n');
    });
};
