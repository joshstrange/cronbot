import { json } from '../format.js';
import type { Register } from './types.js';

export const show: Register = (program, env) => {
  program
    .command('show')
    .description('show one job as JSON')
    .argument('<id>', 'job id or label')
    .action(async (ref: string) => {
      const res = await env.client().getJob(ref);
      env.out(`${json(res.job)}\n`);
    });
};
