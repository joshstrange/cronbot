import { printWarnings, type Register } from './types.js';

export const done: Register = (program, env) => {
  program
    .command('done')
    .description('mark a job done without firing it')
    .argument('<id>', 'job id or label')
    .action(async (ref: string) => {
      const res = await env.client().done(ref);
      printWarnings(env, res.warnings);
      env.out(`marked done: ${res.job.id} (${res.job.label})\n`);
    });
};
