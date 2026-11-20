import { type AgentName, type Config, Invalid } from '@cronbot/core';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import type { AgentAdapter } from './types.js';

export type {
  AgentAdapter,
  Conversation,
  ConversationItem,
  ConversationRead,
  HookInput,
  LaunchOptions,
  LaunchResult,
  TrustedDir,
} from './types.js';
export { CLAUDE_SETTINGS_FILE } from './claude.js';
export { shellQuote } from './shared.js';

const ADAPTERS: Record<AgentName, (config: Config) => AgentAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
};

/** The adapter for an agent, reading its settings from `config.agents`. */
export function getAdapter(name: AgentName, config: Config): AgentAdapter {
  const make = Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : undefined;
  if (!make) throw new Invalid(`unknown agent "${name}"`);
  return make(config);
}
