import { json, listLines } from '../format.js';
import { printWarnings, type Register } from './types.js';

export const list: Register = (program, env) => {
  program
    .command('list')
    .description('list jobs')
    .option('--all', 'include done and failed jobs')
    .option('--json', 'print the jobs as JSON')
    .action(async (o: { all?: boolean; json?: boolean }) => {
      const res = await env.client().listJobs({ all: o.all === true });
      printWarnings(env, res.warnings);
      if (o.json) {
        env.out(`${json(res.jobs)}\n`);
        return;
      }
      if (res.jobs.length === 0) {
        env.out('No jobs.\n');
        return;
      }
      for (const line of listLines(res.jobs, env.now())) env.out(`${line}\n`);
    });
};
