// Codex adapter.
//
// Findings on the installed codex-cli 0.167.0 (from `codex --help`,
// `codex exec --help`, `codex features list`, the hook JSON schemas embedded
// in the binary, and throwaway `codex exec` / interactive probes run with
// `-c` overrides only, never touching the user's config.toml):
//
// 1. System instructions: `-c developer_instructions="<TOML string>"`.
//    Probed: an instruction given this way changed the model's reply. The -c
//    value is parsed as TOML (a raw string is used when it doesn't parse), so
//    it is always written here as a valid TOML basic string.
//
// 2. Stop / waiting signals.
//    - Hooks exist (the `hooks` feature is stable) with the same shape as
//      Claude Code's: `hooks.<Event> = [{ matcher?, hooks = [{ type =
//      "command", command }] }]`. Events: PreModelRequest, PostModelRequest,
//      PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact,
//      SessionStart, SessionEnd, UserPromptSubmit, SubagentStart,
//      SubagentStop, Stop, Interrupt. "Turn finished" is `Stop`, "waiting for
//      approval" is `PermissionRequest`, and their stdin JSON carries
//      `session_id`. There is no idle/"waiting for input" event; a question
//      to the user ends the turn, so `Stop` covers it.
//    - But hooks only run once trusted, and trust is persisted in the user's
//      config.toml. Probed: a `Stop` hook given with -c did not run. Running
//      it would need `--dangerously-bypass-hook-trust`, which also runs every
//      other unreviewed hook (including a cloned repo's own), on every job.
//    - So cronbot uses the fallback, `-c notify=[...]`, which needs no trust.
//      Probed, both under `codex exec` and the interactive TUI: on each
//      finished turn Codex runs the notify argv with ONE extra argument, a
//      JSON object: {"type":"agent-turn-complete","thread-id","turn-id",
//      "cwd","client","input-messages":[...],"last-assistant-message"}.
//      `thread-id` is the session id that `codex resume <id>` takes. The
//      notify argv here is `sh -c '<pipe $1 to report --hook-stdin>'`, so
//      `report` gets the JSON on stdin as it does for Claude.
//    - Notify has no "waiting for approval" event. A permission prompt shown
//      before the agent reports (possible in `read-only` and `ask`) is caught
//      only by the dispatcher's timeout backstop.
//    - The TUI also runs its own short "task title" turn on a separate
//      thread, which fires notify too (probed). parseHookInput ignores it.
//    - `-c notify=` replaces any notify program the user configured, for
//      cronbot runs only.
//
// 3. Permission flags (from the help text; every mode sets sandbox and
//    approval explicitly, so the user's config.toml can't loosen it):
//    - read-only      `-s read-only -a on-request` (Codex's "Read Only" preset)
//    - ask            `-s workspace-write -a on-request` (its default preset)
//    - approve-for-me `--approve-for-me`: "Route approval requests through
//                     automatic review using the workspace-write sandbox"
//    - bypass         `--dangerously-bypass-approvals-and-sandbox`
//    `ask` and `approve-for-me` use the workspace-write sandbox, which also
//    blocks the agent from connecting to cronbot's server on 127.0.0.1 (seen
//    in an end-to-end run: every `cronbot report` failed as "the server is not
//    running"). Codex's network-proxy allowlist is experimental and off by
//    default, so those two modes add `--add-dir <inbox>` instead: `cronbot
//    report` then falls back to writing its report into that mailbox, which
//    the server and the dispatcher drain. `read-only` can write nowhere, so
//    its runs can't report quietly; they surface through notify (or the
//    timeout backstop) as runs that did not report. `bypass` has no sandbox.
//    Under approve-for-me an action the automatic reviewer denies is a
//    refusal, returned to the model; the TUI shows the denial and lets the
//    user approve it afterwards. It is not a prompt and fires no hook or
//    notify. (From the binary's strings; not provoked in a probe, since that
//    needs a risky action.) The system prompt's "if an action is blocked,
//    report needs-you" covers it.
//
// 4. `codex [OPTIONS] [PROMPT]` starts the interactive TUI with the prompt
//    already submitted. Probed: the turn ran and notify fired with the
//    prompt as its input message.
//
// Trust: `$CODEX_HOME/config.toml` (default ~/.codex/config.toml)
// `[projects."<path>"] trust_level = "trusted"`, only ever read here. (The
// interactive probe above ran in an untrusted temp dir with explicit -s/-a and
// was not stopped by a trust prompt; cronbot still requires trust, as for
// Claude, rather than rely on that per mode.)
import type { Config } from '@cronbot/core';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import {
  checkMode,
  envPrefix,
  isRecord,
  listTrusted,
  matchesTrusted,
  parseJson,
  reportCommand,
  shellQuote,
} from './shared.js';
import type { AgentAdapter, HookInput, LaunchOptions, LaunchResult, TrustedDir } from './types.js';

const MODE_FLAGS: Record<Config['agents']['codex']['permission_mode'], string[]> = {
  'read-only': ['-s', 'read-only', '-a', 'on-request'],
  ask: ['-s', 'workspace-write', '-a', 'on-request'],
  'approve-for-me': ['--approve-for-me'],
  bypass: ['--dangerously-bypass-approvals-and-sandbox'],
};

/** The modes whose sandbox is workspace-write, which needs the mailbox added. */
const SANDBOXED_WRITE = new Set<string>(['ask', 'approve-for-me']);

/** The start of the prompt Codex's TUI uses for its own task-title turn. */
const TITLE_PROMPT = 'Generate a concise, single-line task title';

function configFile(): string {
  return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
}

/** `projects` from config.toml, or null when the file can't be read as TOML. */
function readProjects(): Record<string, unknown> | null {
  let doc: unknown;
  try {
    doc = parse(readFileSync(configFile(), 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(doc)) return null;
  return isRecord(doc.projects) ? doc.projects : {};
}

function trusted(entry: unknown): boolean {
  return isRecord(entry) && entry.trust_level === 'trusted';
}

/** A TOML basic string. JSON's escapes are TOML's, bar DEL and lone surrogates. */
export function tomlString(s: string): string {
  return JSON.stringify(s.toWellFormed()).replaceAll('\u007f', '\\u007F');
}

/** A TOML key: bare when it can be, else a quoted key. */
function tomlKey(k: string): string {
  return /^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k);
}

/**
 * `-c shell_environment_policy.set.<NAME>=<value>` for each variable cronbot
 * puts in the agent's env prefix. Codex filters the environment of the shell
 * commands it runs by the user's `shell_environment_policy` (`inherit =
 * "core"` drops every CRONBOT_*), but `set` entries are always added.
 */
function envOverrides(runId: string, env: Record<string, string> | undefined): string[] {
  const vars = { CRONBOT_RUN: runId, ...env };
  return Object.entries(vars).flatMap(([k, v]) => [
    '-c',
    `shell_environment_policy.set.${tomlKey(k)}=${tomlString(v)}`,
  ]);
}

function tomlArray(items: string[]): string {
  return `[${items.map(tomlString).join(', ')}]`;
}

/** True for the notify payload of the TUI's own title turn, not the session's. */
function isTitleTurn(payload: Record<string, unknown>): boolean {
  const inputs = payload['input-messages'];
  if (
    Array.isArray(inputs) &&
    typeof inputs[0] === 'string' &&
    inputs[0].startsWith(TITLE_PROMPT)
  ) {
    return true;
  }
  const last = payload['last-assistant-message'];
  if (typeof last !== 'string') return false;
  const reply = parseJson(last);
  return isRecord(reply) && Object.keys(reply).length === 1 && typeof reply.title === 'string';
}

export function codexAdapter(config: Config): AgentAdapter {
  const agent = config.agents.codex;
  return {
    name: 'codex',

    isTrusted(cwd: string): boolean {
      const projects = readProjects();
      if (projects === null) return true;
      return matchesTrusted(cwd, (key) => trusted(projects[key]));
    },

    trustedDirs(): TrustedDir[] {
      const projects = readProjects() ?? {};
      return listTrusted(
        Object.entries(projects)
          .filter(([, entry]) => trusted(entry))
          .map(([path]) => ({ path, last_used_ms: null })),
      );
    },

    launch(o: LaunchOptions): LaunchResult {
      checkMode('codex', o.permissionMode, agent.permission_mode);
      const flags = MODE_FLAGS[o.permissionMode as keyof typeof MODE_FLAGS];
      const notify = [
        '/bin/sh',
        '-c',
        `printf '%s' "$1" | ${reportCommand(o.cronbotBin, o.runId)}`,
        'cronbot-notify',
      ];
      return {
        argv: [
          ...envPrefix(o.runId, o.env),
          o.command ?? agent.command,
          ...flags,
          ...(SANDBOXED_WRITE.has(o.permissionMode) ? ['--add-dir', o.inboxDir] : []),
          ...agent.args,
          '-c',
          `developer_instructions=${tomlString(o.systemPrompt)}`,
          '-c',
          `notify=${tomlArray(notify)}`,
          ...envOverrides(o.runId, o.env),
          o.prompt,
        ],
        sessionId: null,
      };
    },

    resumeCommand(sessionId: string): string {
      return `codex resume ${shellQuote(sessionId)}`;
    },

    untrustedHelp(cwd: string): string {
      return (
        `Codex has not been told to trust ${cwd}, so it may stop at its folder-trust prompt ` +
        'instead of starting the job. Run `codex` there once and choose to trust the folder.'
      );
    },

    parseHookInput(raw: string): HookInput {
      const payload = parseJson(raw);
      if (!isRecord(payload)) return { sessionId: null, ignore: false };
      if (
        (payload.type !== undefined && payload.type !== 'agent-turn-complete') ||
        isTitleTurn(payload)
      ) {
        return { sessionId: null, ignore: true };
      }
      const id = payload['thread-id'];
      return { sessionId: typeof id === 'string' && id ? id : null, ignore: false };
    },
  };
}
