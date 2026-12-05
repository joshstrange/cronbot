import { makeCtx, fire as fireJob } from '@cronbot/dispatch';
import { skillSource } from '../skill.js';
import type { Register } from './types.js';

// Unlike the other commands, fire runs in-process through @cronbot/dispatch
// instead of CronbotClient: the server's fire route spawns `cronbot fire <id>
// --consume`, so a client-based fire would call itself forever.
export const fire: Register = (program, env) => {
  program
    .command('fire')
    .description('dispatch one job now, regardless of when it is due')
    .argument('<id>', 'job id or label')
    .option('--consume', "count it as the job's dispatch: re-arm or finish it")
    .option('--quiet', 'launch hidden instead of showing the tab')
    .action(async (ref: string, o: { consume?: boolean; quiet?: boolean }) => {
      // In-process, not over HTTP: the server's fire route spawns this very command.
      const ctx = makeCtx({ skillPath: skillSource() });
      const id = ctx.jobs.get(ref).id;
      const res = await fireJob(id, ctx, { consume: o.consume === true, quiet: o.quiet === true });
      env.out(`${id}: ${res.outcome} ${res.detail}\n`);
      if (res.outcome !== 'running' && res.outcome !== 'skipped') process.exitCode = 1;
    });
};
