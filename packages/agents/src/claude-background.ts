// Finds the background work a Claude Code session is still waiting on, from its
// own transcript.
//
// Claude Code can end a turn while work it started in the background is still
// running: a `Bash` command with `run_in_background`, a `Monitor`, an async
// `Agent`, a `Workflow`. When that work finishes, Claude Code wakes the agent
// with a `<task-notification>` and the turn carries on. So a Stop (or idle)
// signal with such work outstanding is the agent pausing, not the agent done.
//
// What the transcript records (Claude Code 2.1):
//
// - a start, as the tool result's structured `toolUseResult`:
//   `backgroundTaskId` (Bash), `agentId` with `status: "async_launched"`
//   (Agent), `taskId` with `status: "async_launched"` (Workflow), or `taskId`
//   with `timeoutMs` (Monitor);
// - an end, as a `<task-notification>` naming the `<task-id>` with a
//   `<status>`: a user turn once it is delivered, or a `queue-operation`
//   enqueue while it waits to be. A Monitor's per-event notices carry no
//   status and so do not end it, except the one it sends when it expires,
//   whose `<event>` starts "[Monitor expired". A notice delivered mid-turn
//   can also appear as a `queued_command` attachment;
// - a stop, as TaskStop's result: "Successfully stopped task: <id> (...)".
//
// Only ends are read from text. A start must come from a structured result, so
// text that merely quotes a notification can only ever end a task: the safe
// direction, since an ended task lets the signal show the run.
import { readFileSync, statSync } from 'node:fs';
import { MAX_TRANSCRIPT_BYTES } from './claude-conversation.js';
import { isRecord } from './shared.js';

const NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const TASK_ID = /<task-id>([^<\s]+)<\/task-id>/;
const STATUS = /<status>([^<\s]+)<\/status>/;
const EXPIRED = /<event>\s*\[Monitor expired/;
const STOPPED = /^Successfully stopped task: (\S+)/;
const MAYBE_RELEVANT = /toolUseResult|task-notification/;

/** The background task a tool result started, or null. */
function startedTask(result: Record<string, unknown>): string | null {
  const id = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const bg = id(result.backgroundTaskId);
  if (bg) return bg;
  if (result.status === 'async_launched') return id(result.agentId) ?? id(result.taskId);
  if ('timeoutMs' in result) return id(result.taskId);
  return null;
}

/** Ids of the tasks the notifications in `text` say have ended. */
function endedTasks(text: string): string[] {
  const ids: string[] = [];
  for (const m of text.matchAll(NOTIFICATION)) {
    const body = m[1] ?? '';
    const id = TASK_ID.exec(body)?.[1];
    const status = STATUS.exec(body)?.[1];
    if (!id) continue;
    if (status ? status !== 'running' : EXPIRED.test(body)) ids.push(id);
  }
  return ids;
}

/** Every piece of text a transcript entry carries as content: a string, or text blocks. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .join('\n');
}

/**
 * The background tasks a transcript started and has not yet seen end, in the
 * order they started. Unparseable lines are skipped, as are a subagent's
 * (sidechain) entries: its tasks wake the subagent, not the session.
 */
export function pendingBackgroundTasks(transcript: string): string[] {
  const open = new Set<string>();
  const ended = new Set<string>();
  for (const line of transcript.split('\n')) {
    // Most lines are none of these; skip them before paying for JSON.parse.
    if (!MAYBE_RELEVANT.test(line)) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.isSidechain === true) continue;

    if (entry.type === 'queue-operation' && entry.operation === 'enqueue') {
      for (const id of endedTasks(contentText(entry.content))) ended.add(id);
      continue;
    }
    // A notice delivered mid-turn, as a queued command.
    const attachment = entry.attachment;
    if (entry.type === 'attachment' && isRecord(attachment)) {
      for (const id of endedTasks(contentText(attachment.prompt))) ended.add(id);
      continue;
    }
    if (entry.type !== 'user') continue;

    const result = entry.toolUseResult;
    if (isRecord(result)) {
      const started = startedTask(result);
      if (started && !ended.has(started)) open.add(started);
      const stopped =
        typeof result.message === 'string' ? STOPPED.exec(result.message)?.[1] : undefined;
      if (stopped) ended.add(stopped);
    }
    const message = entry.message;
    if (isRecord(message)) {
      for (const id of endedTasks(contentText(message.content))) ended.add(id);
    }
  }
  return [...open].filter((id) => !ended.has(id));
}

/**
 * The pending background tasks of a transcript file, or [] when it can't be
 * read (or is too large to read whole): with nothing known, the signal stands.
 */
export function readPendingBackgroundTasks(file: string): string[] {
  try {
    if (statSync(file).size > MAX_TRANSCRIPT_BYTES) return [];
    return pendingBackgroundTasks(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}
