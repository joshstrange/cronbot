// Reads Claude Code's own session transcript:
// `<config dir>/projects/<encoded cwd>/<session id>.jsonl`, one JSON object per line.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { isRecord } from './shared.js';
import type { Conversation, ConversationItem, ConversationRead } from './types.js';

export const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
export const MAX_STEP_OUTPUT = 16384;

const SAFE_ID = /^[A-Za-z0-9-]+$/;

/** The transcript file for a session id, or null. Ids with other characters never reach a path. */
export function findClaudeSession(sessionId: string, configDir: string): string | null {
  if (!SAFE_ID.test(sessionId)) return null;
  const projects = join(configDir, 'projects');
  let entries: string[];
  try {
    entries = readdirSync(projects);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const file = join(projects, entry, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** Text that Claude Code injects as a "user" turn but the person never typed. */
function injected(text: string): boolean {
  const t = text.trimStart();
  return (
    t.startsWith('<system-reminder>') ||
    t.startsWith('<command-') ||
    t.startsWith('<local-command-')
  );
}

function relPath(path: string, cwd: string | null): string {
  if (cwd && isAbsolute(path)) {
    const rel = relative(cwd, path);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
  }
  return path;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function title(tool: string, input: unknown, cwd: string | null): string {
  const o = isRecord(input) ? input : {};
  if (tool === 'Bash') {
    const description = str(o.description).trim();
    if (description) return description;
    const first = str(o.command).split('\n')[0]?.trim() ?? '';
    return first ? `Ran ${first}` : tool;
  }
  const verb =
    tool === 'Read' ? 'Read' : tool === 'Edit' ? 'Edited' : tool === 'Write' ? 'Wrote' : null;
  const file = str(o.file_path);
  if (verb && file) return `${verb} ${relPath(file, cwd)}`;
  return tool;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push('[image]');
  }
  return parts.join('\n');
}

type Step = Extract<ConversationItem, { kind: 'step' }>;

export function parseClaudeTranscript(text: string, opts: { cwd: string | null }): Conversation {
  let prompt: string | null = null;
  const items: ConversationItem[] = [];
  const steps = new Map<string, Step>();

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    if (entry.type !== 'user' && entry.type !== 'assistant') continue;
    if (entry.isSidechain === true || entry.isMeta === true) continue;
    // An auto-compaction summary (and anything else only the transcript view
    // shows) was never said by the user or the agent.
    if (
      entry.type === 'user' &&
      (entry.isCompactSummary === true || entry.isVisibleInTranscriptOnly === true)
    ) {
      continue;
    }
    const message = entry.message;
    if (!isRecord(message)) continue;
    const at = typeof entry.timestamp === 'string' ? entry.timestamp : null;
    const role = entry.type === 'user' ? 'user' : 'agent';
    const blocks: unknown[] =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : Array.isArray(message.content)
          ? message.content
          : [];

    for (const block of blocks) {
      if (!isRecord(block)) continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        const body = block.text;
        if (!body.trim() || (role === 'user' && injected(body))) continue;
        if (role === 'user' && prompt === null && items.length === 0) prompt = body;
        else items.push({ kind: 'message', role, text: body, at });
      } else if (block.type === 'tool_use' && role === 'agent') {
        const tool = str(block.name) || 'tool';
        const step: Step = {
          kind: 'step',
          tool,
          title: title(tool, block.input, opts.cwd),
          input: JSON.stringify(block.input ?? {}, null, 2) ?? '{}',
          output: null,
          output_truncated: false,
          is_error: false,
          at,
        };
        items.push(step);
        if (typeof block.id === 'string') steps.set(block.id, step);
      } else if (block.type === 'tool_result' && role === 'user') {
        const step =
          typeof block.tool_use_id === 'string' ? steps.get(block.tool_use_id) : undefined;
        if (!step) continue;
        const out = resultText(block.content);
        step.output_truncated = out.length > MAX_STEP_OUTPUT;
        step.output = step.output_truncated ? out.slice(0, MAX_STEP_OUTPUT) : out;
        step.is_error = block.is_error === true;
      }
    }
  }

  const last = items[items.length - 1];
  return { prompt, items, complete: last?.kind === 'message' && last.role === 'agent' };
}

/** Reads and parses one transcript file, giving the reason copy on failure. */
export function readClaudeConversation(
  sessionId: string,
  configDir: string,
  opts: { cwd: string | null },
): ConversationRead {
  const file = findClaudeSession(sessionId, configDir);
  if (!file)
    return { conversation: null, reason: "Claude's saved conversation for this run is gone." };
  try {
    const size = statSync(file).size;
    if (size > MAX_TRANSCRIPT_BYTES) {
      const mb = Math.round(size / (1024 * 1024));
      return {
        conversation: null,
        reason: `This conversation is too large to show here (${mb} MB). Open it with the resume command.`,
      };
    }
    return { conversation: parseClaudeTranscript(readFileSync(file, 'utf8'), opts), reason: null };
  } catch {
    return { conversation: null, reason: "Claude's saved conversation couldn't be read." };
  }
}
