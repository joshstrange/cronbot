import { snoozedLine } from '../format.js';
import { printWarnings, type Register } from './types.js';

export const snooze: Register = (program, env) => {
  program
    .command('snooze')
    .description('push a job further out')
    .argument('<id>', 'job id or label')
    .argument('<dur>', '30m, 6h, 3d, 2w, 1mo, 1y')
    .action(async (ref: string, dur: string) => {
      const res = await env.client().snooze(ref, dur);
      printWarnings(env, res.warnings);
      env.out(`${snoozedLine(res.job, env.now(), env.config().tab_prefix)}\n`);
    });
};
