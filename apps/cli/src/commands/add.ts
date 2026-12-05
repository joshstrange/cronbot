import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import type { CreateJob } from '@cronbot/protocol';
import { json, jobLine } from '../format.js';
import { printWarnings, type Register } from './types.js';

/** The current git branch of `dir`, or null outside a repository. */
function gitBranch(dir: string): string | null {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim();
    return out && out !== 'HEAD' ? out : null;
  } catch {
    return null;
  }
}

/** `~` and relative paths made absolute, the way a shell user means them. */
export function absolutePath(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return resolvePath(homedir(), p.slice(2));
  return resolvePath(p);
}

interface AddOptions {
  at?: string;
  in?: string;
  cwd?: string;
  workspace?: string;
  label?: string;
  every?: string;
  until?: string;
  context?: string;
  contextStdin?: boolean;
  agent?: 'claude' | 'codex';
  permissionMode?: CreateJob['permission_mode'];
  json?: boolean;
}

export const add: Register = (program, env) => {
  program
    .command('add')
    .description('schedule a job')
    .argument('<text>', 'what the future agent should do')
    .option('--at <when>', 'YYYY-MM-DD | "YYYY-MM-DD HH:MM" | HH:MM')
    .option('--in <dur>', '30m, 6h, 3d, 2w, 1mo, 1y')
    .option('--cwd <dir>', 'directory the tab opens in (default: current directory)')
    .option('--workspace <name>', 'Herdr space name')
    .option('--label <slug>', 'tab slug (default: derived from the text)')
    .option('--every <dur>', 'repeat interval, minimum 1h')
    .option('--until <date>', 'stop repeating after this date')
    .option('--context <text>', 'background for the future agent')
    .option('--context-stdin', 'read --context from stdin')
    .option('--agent <name>', 'claude or codex (default: the configured agent)')
    .option('--permission-mode <mode>', "the agent's permission mode (tighten only)")
    .option('--json', 'print the job as JSON')
    .action(async (text: string, o: AddOptions) => {
      const cwd = absolutePath(o.cwd ?? process.cwd());
      let context = o.context;
      if (o.contextStdin) context = (await env.stdin()).trim() || undefined;

      const body: CreateJob = {
        text,
        cwd,
        origin: {
          tool: 'cli',
          cwd: process.cwd(),
          // Claude Code sets CLAUDE_CODE_SESSION_ID: the id of the session's transcript.
          session_id: env.vars['CLAUDE_CODE_SESSION_ID'] || env.vars['CLAUDE_SESSION_ID'] || null,
          git_branch: gitBranch(cwd),
        },
      };
      if (o.at !== undefined) body.at = o.at;
      if (o.in !== undefined) body.in = o.in;
      if (o.workspace !== undefined) body.workspace = o.workspace;
      if (o.label !== undefined) body.label = o.label;
      if (o.every !== undefined) body.every = o.every;
      if (o.until !== undefined) body.until = o.until;
      if (context !== undefined) body.context = context;
      if (o.agent !== undefined) body.agent = o.agent;
      if (o.permissionMode !== undefined) body.permission_mode = o.permissionMode;

      const res = await env.client().createJob(body);
      printWarnings(env, res.warnings);
      if (o.json) env.out(`${json(res.job)}\n`);
      else env.out(`${jobLine(res.job, env.now(), env.config().tab_prefix)}\n`);
    });
};
