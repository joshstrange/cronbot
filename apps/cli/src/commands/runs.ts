import { json, runLine } from '../format.js';
import type { Register } from './types.js';

export const runs: Register = (program, env) => {
  program
    .command('runs')
    .description("a job's runs, newest first as the server orders them (all runs without an id)")
    .argument('[id]', 'job id or label')
    .option('--state <state>', 'only runs in this state')
    .option('--json', 'print the runs as JSON')
    .action(async (ref: string | undefined, o: { state?: string; json?: boolean }) => {
      const client = env.client();
      const res = ref
        ? await client.jobRuns(ref)
        : await client.listRuns(o.state ? { state: o.state } : {});
      const rows = ref && o.state ? res.runs.filter((r) => r.state === o.state) : res.runs;
      if (o.json) {
        env.out(`${json(rows)}\n`);
        return;
      }
      if (rows.length === 0) {
        env.out('No runs.\n');
        return;
      }
      for (const run of rows) env.out(`${runLine(run)}\n`);
    });
};
