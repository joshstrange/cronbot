import type { AgentName } from '@cronbot/core';

export interface LaunchOptions {
  runId: string;
  /** The directory the agent starts in. The caller (hc's terminal.run `cwd`) sets it; argv does not. */
  cwd: string;
  /** The user prompt, passed last in argv. */
  prompt: string;
  /** Appended to the agent's own system prompt. */
  systemPrompt: string;
  /**
   * A shell command prefix that runs cronbot, e.g. `"/usr/bin/node" "/opt/cronbot/main.js"`.
   * Embedded as-is in hook commands, which a shell runs.
   */
  cronbotBin: string;
  /** A per-run directory the adapter may write its own files into. */
  runDir: string;
  /** The run's effective permission mode: the job's own, else the agent's configured one. */
  permissionMode: string;
  /**
   * cronbot's report mailbox (`paths().inbox`). `cronbot report` writes a
   * report here when it cannot reach the server, so an adapter whose sandbox
   * blocks the server's loopback port must leave this directory writable.
   */
  inboxDir: string;
  /**
   * The agent program as the caller resolved it (an absolute path), used in
   * place of the configured command. hc starts argv from Herdr's environment,
   * not the caller's, so a bare name there may not be found.
   */
  command?: string;
  /**
   * Environment the agent (and so its hooks and `cronbot report`) must see,
   * after `CRONBOT_RUN`: the dispatcher pins its state and config dirs here.
   */
  env?: Record<string, string>;
}

export interface LaunchResult {
  /** The program argv, starting with the agent itself (never an `env` wrapper). */
  argv: string[];
  /** Environment to start it with, on top of Herdr's: `CRONBOT_RUN=<id>`, then the caller's `env`. */
  env: Record<string, string>;
  /** The agent session id, when the agent lets it be set up front. */
  sessionId: string | null;
}

export interface TrustedDir {
  path: string;
  last_used_ms: number | null;
}

/** What `cronbot report --hook-stdin` learns from an agent's hook or notify payload. */
export interface HookInput {
  /** The agent's session id, for `resumeCommand`, when the payload carries one. */
  sessionId: string | null;
  /** True when the payload is not about the run's own session and must not be acted on. */
  ignore: boolean;
  /**
   * Set when the signal is the agent pausing rather than waiting on the user:
   * its turn ended (or it went idle) with background work still running, which
   * wakes it again when it finishes. Says what it is waiting on, for the log.
   */
  busy?: string;
}

export type ConversationItem =
  | { kind: 'message'; role: 'user' | 'agent'; text: string; at: string | null }
  | {
      kind: 'step';
      tool: string;
      title: string;
      input: string;
      output: string | null;
      output_truncated: boolean;
      is_error: boolean;
      at: string | null;
    };

export interface Conversation {
  /** The first user text: cronbot's launch prompt. Not in `items`. */
  prompt: string | null;
  items: ConversationItem[];
  /** The last item is agent text: the agent finished its turn. */
  complete: boolean;
}

export type ConversationRead =
  { conversation: Conversation; reason: null } | { conversation: null; reason: string };

export interface AgentAdapter {
  name: AgentName;
  /** Read-only. An unreadable agent config gives true: never block on a guess. */
  isTrusted(cwd: string): boolean;
  /** Trusted directories that exist, deduped by realpath, most recently used first. */
  trustedDirs(): TrustedDir[];
  launch(o: LaunchOptions): LaunchResult;
  /** 'claude --resume <id>' | 'codex resume <id>' */
  resumeCommand(sessionId: string): string;
  /** How to fix an untrusted cwd, for degrade reasons and warnings. */
  untrustedHelp(cwd: string): string;
  /** Reads the JSON the agent's stop/waiting signal handed to `report --hook-stdin`. */
  parseHookInput(raw: string): HookInput;
  /** The run's conversation, read from the agent's own session file. */
  readConversation?(sessionId: string, opts: { cwd: string | null }): ConversationRead;
}
