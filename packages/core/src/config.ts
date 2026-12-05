import { readFileSync } from 'node:fs';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { ConfigError, Invalid } from './errors.js';
import { paths } from './paths.js';

export const AGENTS = ['claude', 'codex'] as const;
export type AgentName = (typeof AGENTS)[number];

/** Each agent's permission modes, strictest first. */
export const PERMISSION_ORDER = {
  claude: ['plan', 'dontAsk', 'manual', 'acceptEdits', 'auto', 'bypassPermissions'],
  codex: ['read-only', 'ask', 'approve-for-me', 'bypass'],
} as const satisfies Record<AgentName, readonly string[]>;

export type PermissionMode<A extends AgentName = AgentName> = (typeof PERMISSION_ORDER)[A][number];

function rank(agent: AgentName, mode: string): number {
  const order: readonly string[] | undefined = PERMISSION_ORDER[agent];
  if (!order) throw new Invalid(`unknown agent "${agent}"`);
  const i = order.indexOf(mode);
  if (i < 0) {
    throw new Invalid(
      `unknown permission mode "${mode}" for ${agent}. Use one of: ${order.join(', ')}`,
    );
  }
  return i;
}

/**
 * True when `mode` is equal to or stricter than `than` for this agent.
 * Throws Invalid for a mode the agent doesn't have.
 */
export function isAtLeastAsStrict(agent: AgentName, mode: string, than: string): boolean {
  return rank(agent, mode) <= rank(agent, than);
}

const text = z.string().min(1, 'must not be empty');

const ClaudeAgentSchema = z
  .strictObject({
    command: text.default('claude'),
    args: z.array(z.string()).default(() => []),
    permission_mode: z.enum(PERMISSION_ORDER.claude).default('auto'),
    allow_bypass: z.boolean().default(false),
  })
  .superRefine((agent, ctx) => {
    if (agent.permission_mode === 'bypassPermissions' && !agent.allow_bypass) {
      ctx.addIssue({
        code: 'custom',
        path: ['permission_mode'],
        message: 'bypassPermissions also needs allow_bypass = true',
      });
    }
  });

const CodexAgentSchema = z.strictObject({
  command: text.default('codex'),
  args: z.array(z.string()).default(() => []),
  permission_mode: z.enum(PERMISSION_ORDER.codex).default('approve-for-me'),
});

const ConfigSchema = z.strictObject({
  default_agent: z.enum(AGENTS).default('claude'),
  default_workspace: text.default('cronbot'),
  tab_prefix: z.string().default('⏰ '),
  serve: z
    .strictObject({
      port: z.int().min(1).max(65535).default(7477),
      hosts: z
        .array(text)
        .min(1)
        .default(() => ['127.0.0.1']),
    })
    .prefault({}),
  push_command: text.nullable().default(null),
  notes_file: text.nullable().default(null),
  user_name: text.nullable().default(null),
  /** Where the agent that reads a plain-words request (`cronbot ask`) starts. */
  ask: z
    .strictObject({
      cwd: text.default('~'),
    })
    .prefault({}),
  agents: z
    .strictObject({
      claude: ClaudeAgentSchema.prefault({}),
      codex: CodexAgentSchema.prefault({}),
    })
    .prefault({}),
});

export type Config = z.output<typeof ConfigSchema>;

function dotted(path: readonly PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === 'number' ? `[${key}]` : `${i ? '.' : ''}${String(key)}`))
    .join('');
}

function describeIssues(file: string, error: z.ZodError): string {
  const lines = error.issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => `${file}: ${dotted([...issue.path, key])}: unknown key`)
      : [`${file}: ${dotted(issue.path) || '(top level)'}: ${issue.message}`],
  );
  return lines.join('\n');
}

function isMissing(e: unknown): boolean {
  return e instanceof Error && (e as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Reads the TOML config (default: paths().configFile). A missing file means
 * all defaults. An unknown key or a bad value is a ConfigError naming the
 * file and the dotted key.
 */
export function loadConfig(file: string = paths().configFile): Config {
  let source = '';
  try {
    source = readFileSync(file, 'utf8');
  } catch (e) {
    if (!isMissing(e)) {
      throw new ConfigError(`${file}: cannot read: ${(e as Error).message}`, { cause: e });
    }
  }
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (e) {
    throw new ConfigError(`${file}: ${(e as Error).message}`, { cause: e });
  }
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(describeIssues(file, result.error));
  return result.data;
}
