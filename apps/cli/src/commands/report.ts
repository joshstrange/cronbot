import { ApiUnavailable } from '@cronbot/client';
import { paths } from '@cronbot/core';
import { queueReport } from '@cronbot/dispatch';
import type { Report } from '@cronbot/protocol';
import type { Register } from './types.js';

/** The server could not be reached, and the report could not be queued in the mailbox either. */
export class ReportNotQueued extends Error {
  readonly unavailable: ApiUnavailable;

  constructor(unavailable: ApiUnavailable, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`cannot queue the report in the mailbox (${paths().inbox}): ${detail}`, { cause });
    this.name = 'ReportNotQueued';
    this.unavailable = unavailable;
  }
}

interface ReportOptions {
  run?: string;
  reason?: string;
  summary?: string;
  ifUnreported?: boolean;
  hookStdin?: boolean;
}

/** The spellings a brief may use for an outcome. */
const OUTCOMES: Record<string, 'needs_you' | 'nothing' | 'snooze'> = {
  'needs-you': 'needs_you',
  needs_you: 'needs_you',
  nothing: 'nothing',
  snooze: 'snooze',
};

export const report: Register = (program, env) => {
  program
    .command('report')
    .description(
      "end a run: report <needs-you|nothing|snooze DUR>, or --if-unreported (an agent hook's call)",
    )
    .argument('[outcome]', 'needs-you | nothing | snooze')
    .argument('[dur]', 'for snooze: 30m, 6h, 3d, 2w, 1mo, 1y')
    .option('--run <id>', 'the run to report on (default: $CRONBOT_RUN)')
    .option('--reason <text>')
    .option('--summary <text>')
    .option('--if-unreported', 'only act when the run has not reported yet')
    .option('--hook-stdin', "read the agent's hook payload from stdin and pass it to the server")
    .action(async (outcome: string | undefined, dur: string | undefined, o: ReportOptions) => {
      const runId = o.run || env.vars['CRONBOT_RUN'];
      if (!runId) throw new Error('no run id: pass --run <id> or set CRONBOT_RUN');

      const common: { reason?: string; summary?: string; hook_raw?: string } = {};
      if (o.reason !== undefined) common.reason = o.reason;
      if (o.summary !== undefined) common.summary = o.summary;
      if (o.hookStdin) {
        const raw = await env.stdin();
        if (raw.trim()) common.hook_raw = raw;
      }

      let body: Report;
      if (o.ifUnreported) {
        if (outcome) throw new Error('--if-unreported takes no outcome');
        body = { outcome: 'if_unreported', ...common };
      } else {
        const kind = outcome === undefined ? undefined : OUTCOMES[outcome];
        if (!kind) throw new Error('report needs an outcome: needs-you, nothing or snooze DUR');
        if (kind === 'snooze') {
          if (!dur) throw new Error('snooze needs a duration, e.g. report snooze 2h');
          body = { outcome: 'snooze', for: dur, ...common };
        } else {
          if (dur) throw new Error(`unexpected argument "${dur}"`);
          body = { outcome: kind, ...common };
        }
      }

      let res;
      try {
        res = await env.client(runId).report(runId, body);
      } catch (e) {
        // The server answered and refused (ApiError): that stands. Only a
        // server that can't be reached at all (down, or blocked by an agent's
        // sandbox) gets the report queued, for `serve` or `tick` to apply.
        if (!(e instanceof ApiUnavailable)) throw e;
        let file: string;
        try {
          file = queueReport(runId, body);
        } catch (writeError) {
          throw new ReportNotQueued(e, writeError);
        }
        env.err(`cronbot: server unreachable; report queued in the mailbox (${file})\n`);
        return;
      }
      env.out(`run ${res.run.id}: ${res.run.state}\n`);
    });
};
