import { printWarnings, type Register } from './types.js';

export const rm: Register = (program, env) => {
  program
    .command('rm')
    .description('delete jobs')
    .argument('<id...>', 'job ids or labels')
    .action(async (refs: string[]) => {
      const client = env.client();
      for (const ref of refs) {
        const res = await client.removeJob(ref);
        printWarnings(env, res.warnings);
        env.out(`removed ${res.removed} (${res.label ?? ''})\n`);
      }
    });
};
