// Claude Code adapter.
//
// - Session id: set up front with --session-id, so resume works from launch.
// - Stop / waiting signals: the `Stop` and `Notification` hooks, from a
//   per-run settings file passed with --settings. Each runs
//   `report --if-unreported`, which reads the hook JSON (with `session_id`)
//   on stdin. The same file allows the one `<cronbot> report` Bash command,
//   so reporting needs no approval in the stricter modes.
// - Trust: ~/.claude.json `projects[<path>].hasTrustDialogAccepted`. That
//   file is Claude Code's live state, rewritten by every running session, so
//   it is only ever read here.
import type { Config } from '@cronbot/core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readClaudeConversation } from './claude-conversation.js';
import {
  checkMode,
  agentEnv,
  isRecord,
  listTrusted,
  matchesTrusted,
  parseJson,
  reportCommand,
  shellQuote,
} from './shared.js';
import type {
  AgentAdapter,
  ConversationRead,
  HookInput,
  LaunchOptions,
  LaunchResult,
  TrustedDir,
} from './types.js';

export const CLAUDE_SETTINGS_FILE = 'claude-settings.json';

/** `projects` from ~/.claude.json, or null when the file can't be read as JSON. */
function readProjects(): Record<string, unknown> | null {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(join(homedir(), '.claude.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(doc)) return null;
  return isRecord(doc.projects) ? doc.projects : {};
}

function accepted(entry: unknown): entry is Record<string, unknown> {
  return isRecord(entry) && entry.hasTrustDialogAccepted === true;
}

export function claudeAdapter(config: Config): AgentAdapter {
  const agent = config.agents.claude;
  return {
    name: 'claude',

    isTrusted(cwd: string): boolean {
      const projects = readProjects();
      if (projects === null) return true;
      return matchesTrusted(cwd, (key) => accepted(projects[key]));
    },

    trustedDirs(): TrustedDir[] {
      const projects = readProjects() ?? {};
      const rows: TrustedDir[] = [];
      for (const [path, entry] of Object.entries(projects)) {
        if (!accepted(entry)) continue;
        const started = entry.lastStartTime;
        rows.push({
          path,
          last_used_ms: typeof started === 'number' && Number.isFinite(started) ? started : null,
        });
      }
      return listTrusted(rows);
    },

    launch(o: LaunchOptions): LaunchResult {
      checkMode('claude', o.permissionMode, agent.permission_mode);
      const report = { type: 'command', command: reportCommand(o.cronbotBin, o.runId) };
      const hook = [{ hooks: [report] }];
      // Asking the user is waiting on them, though the turn has not ended: this
      // shows a run held after its needs-you report with the question on screen.
      // The report never exits 2, so it can't block the question.
      const asking = [{ matcher: 'AskUserQuestion', hooks: [report] }];
      const settingsFile = join(o.runDir, CLAUDE_SETTINGS_FILE);
      mkdirSync(o.runDir, { recursive: true });
      const settings = {
        hooks: { Stop: hook, Notification: hook, PreToolUse: asking },
        // Exactly the reporting command, written as the brief writes it, so a
        // run under a stricter mode (manual, acceptEdits, dontAsk) can still
        // end quietly. Nothing broader; the user's own settings are untouched.
        permissions: { allow: [`Bash(${o.cronbotBin} report:*)`] },
      };
      writeFileSync(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
      const sessionId = randomUUID();
      return {
        argv: [
          o.command ?? agent.command,
          '--permission-mode',
          o.permissionMode,
          ...(agent.allow_bypass ? ['--allow-dangerously-skip-permissions'] : []),
          ...agent.args,
          '--session-id',
          sessionId,
          '--settings',
          settingsFile,
          '--append-system-prompt',
          o.systemPrompt,
          o.prompt,
        ],
        env: agentEnv(o.runId, o.env),
        sessionId,
      };
    },

    resumeCommand(sessionId: string): string {
      return `claude --resume ${shellQuote(sessionId)}`;
    },

    untrustedHelp(cwd: string): string {
      return (
        `Claude Code has never run in ${cwd}, so it would open on the folder-trust dialog ` +
        'instead of the job. Run `claude` there once and accept the dialog.'
      );
    },

    readConversation(sessionId: string, opts: { cwd: string | null }): ConversationRead {
      const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
      return readClaudeConversation(sessionId, dir, opts);
    },

    parseHookInput(raw: string): HookInput {
      const payload = parseJson(raw);
      const id = isRecord(payload) ? payload.session_id : undefined;
      return { sessionId: typeof id === 'string' && id ? id : null, ignore: false };
    },
  };
}
