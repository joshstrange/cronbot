import { makeCtx, tick as runTick } from '@cronbot/dispatch';
import { setupPath } from '@cronbot/platform';
import { skillSource } from '../skill.js';
import type { Register } from './types.js';

export const tick: Register = (program, env) => {
  program
    .command('tick')
    .description('dispatch everything due (the scheduler entry point)')
    .option('--dry-run', 'say what would happen without doing it')
    .action(async (o: { dryRun?: boolean }) => {
      setupPath();
      const report = await runTick(makeCtx({ skillPath: skillSource() }), {
        dryRun: o.dryRun === true,
      });
      if (o.dryRun) return;
      for (const d of report.dispatched) env.out(`${d.jobId}: ${d.outcome} ${d.detail}\n`);
    });
};
