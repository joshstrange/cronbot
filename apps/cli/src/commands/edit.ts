import type { EditJob } from '@cronbot/protocol';
import { json, jobLine } from '../format.js';
import { absolutePath } from './add.js';
import { printWarnings, type Register } from './types.js';

interface EditOptions {
  text?: string;
  at?: string;
  in?: string;
  tz?: string;
  cwd?: string;
  workspace?: string;
  label?: string;
  every?: string;
  until?: string;
  context?: string;
  contextStdin?: boolean;
  agent?: string;
  permissionMode?: string;
  force?: boolean;
  json?: boolean;
}

/** `''` on the command line clears a field; the API spells that `null`. */
const clearable = (v: string): string | null => (v === '' ? null : v);

export const edit: Register = (program, env) => {
  program
    .command('edit')
    .description('change a job in place, keeping its id')
    .argument('<id>', 'job id or label')
    .option('--text <text>')
    .option('--at <when>', 'YYYY-MM-DD | "YYYY-MM-DD HH:MM" | HH:MM')
    .option('--in <dur>', '30m, 6h, 3d, 2w, 1mo, 1y')
    .option('--tz <iana>', 're-zone the wall clock, e.g. America/Chicago')
    .option('--cwd <dir>', 'directory the tab opens in')
    .option('--workspace <name>', "Herdr space name ('' resets it)")
    .option('--label <slug>', "tab slug ('' re-derives it from the text)")
    .option('--every <dur>', "repeat interval, minimum 1h ('' clears)")
    .option('--until <date>', "stop repeating after this date ('' clears)")
    .option('--context <text>', "background for the future agent ('' clears)")
    .option('--context-stdin', 'read --context from stdin')
    .option('--agent <name>', "claude or codex ('' resets it)")
    .option('--permission-mode <mode>', "the agent's permission mode ('' resets it)")
    .option('--force', 'edit even while the job is mid-dispatch')
    .option('--json', 'print the job as JSON')
    .action(async (ref: string, o: EditOptions) => {
      const patch: EditJob = {};
      const changed: string[] = [];
      if (o.text !== undefined) {
        patch.text = o.text;
        changed.push('text');
      }
      if (o.at !== undefined) patch.at = o.at;
      if (o.in !== undefined) patch.in = o.in;
      if (o.at !== undefined || o.in !== undefined) changed.push('due');
      if (o.tz !== undefined) {
        patch.tz = clearable(o.tz);
        changed.push('tz');
      }
      if (o.cwd !== undefined) {
        patch.cwd = absolutePath(o.cwd);
        changed.push('cwd');
      }
      if (o.workspace !== undefined) {
        patch.workspace = clearable(o.workspace);
        changed.push('workspace');
      }
      if (o.label !== undefined) {
        patch.label = clearable(o.label);
        changed.push('label');
      }
      if (o.every !== undefined) {
        patch.every = clearable(o.every);
        changed.push('every');
      }
      if (o.until !== undefined) {
        patch.until = clearable(o.until);
        changed.push('until');
      }
      if (o.contextStdin) {
        patch.context = (await env.stdin()).trim() || null;
        changed.push('context');
      } else if (o.context !== undefined) {
        patch.context = clearable(o.context);
        changed.push('context');
      }
      if (o.agent !== undefined) {
        patch.agent = clearable(o.agent) as EditJob['agent'];
        changed.push('agent');
      }
      if (o.permissionMode !== undefined) {
        patch.permission_mode = clearable(o.permissionMode) as EditJob['permission_mode'];
        changed.push('permission_mode');
      }
      if (changed.length === 0) {
        throw new Error(
          'nothing to edit; pass at least one of --text/--at/--in/--tz/--cwd/--workspace/' +
            '--label/--every/--until/--context/--agent/--permission-mode',
        );
      }

      const res = await env.client().editJob(ref, patch, { force: o.force === true });
      printWarnings(env, res.warnings);
      if (o.json) {
        env.out(`${json(res.job)}\n`);
        return;
      }
      env.out(`${jobLine(res.job, env.now(), env.config().tab_prefix)}\n`);
      env.out(`  changed: ${changed.join(', ')}\n`);
      if ((o.at !== undefined || o.in !== undefined) && res.job.every) {
        // The series advances from the stored due, so moving it moves every future occurrence.
        env.out(`  re-phased: every ${res.job.every} now runs from ${res.job.due.slice(11, 16)}\n`);
      }
    });
};
