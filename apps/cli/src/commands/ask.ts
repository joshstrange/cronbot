import type { Ask } from '@cronbot/protocol';
import { absolutePath } from './add.js';
import { json } from '../format.js';
import { printWarnings, type Register } from './types.js';

interface AskOptions {
  cwd?: string;
  stdin?: boolean;
  agent?: 'claude' | 'codex';
  json?: boolean;
}

export const ask: Register = (program, env) => {
  program
    .command('ask')
    .description('say what to schedule, in plain words; an agent turns it into a job')
    .argument('[text...]', 'the request, e.g. "check the nightly build tomorrow morning"')
    .option('--cwd <dir>', 'where the agent starts, and the project meant (default: here)')
    .option('--stdin', 'read the request from stdin')
    .option('--agent <name>', 'claude or codex (default: the configured agent)')
    .option('--json', 'print the ask job as JSON')
    .action(async (words: string[], o: AskOptions) => {
      const text = (o.stdin ? await env.stdin() : words.join(' ')).trim();
      if (!text)
        throw new Error('say what to schedule, e.g. cronbot ask check the deploy tomorrow at 9');
      const body: Ask = {
        text,
        cwd: absolutePath(o.cwd ?? process.cwd()),
        origin: {
          tool: 'cli',
          cwd: process.cwd(),
          session_id: env.vars['CLAUDE_CODE_SESSION_ID'] || env.vars['CLAUDE_SESSION_ID'] || null,
        },
      };
      if (o.agent !== undefined) body.agent = o.agent;

      const res = await env.client().ask(body);
      printWarnings(env, res.warnings);
      if (o.json) {
        env.out(`${json(res.job)}\n`);
        return;
      }
      env.out(
        `An agent is scheduling it now (${res.job.id}). It shows in cronbot list when done; ` +
          'if it has a question, its tab opens in Herdr.\n',
      );
    });
};
