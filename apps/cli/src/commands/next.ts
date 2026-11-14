import { dueOf, nextLines } from '../format.js';
import type { Register } from './types.js';

export const next: Register = (program, env) => {
  program
    .command('next')
    .description('the soonest pending job')
    .action(async () => {
      const { jobs } = await env.client().listJobs();
      const pending = jobs.filter((j) => j.status === 'pending');
      if (pending.length === 0) {
        env.out('No jobs.\n');
        return;
      }
      const at = (j: (typeof pending)[number]): number => dueOf(j)?.toMillis() ?? Infinity;
      const first = pending.reduce((a, b) => (at(b) < at(a) ? b : a));
      for (const line of nextLines(first, env.now(), env.config().tab_prefix)) env.out(`${line}\n`);
    });
};
