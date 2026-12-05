import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingBackgroundTasks } from '../src/claude-background.js';

// Lines shaped like Claude Code 2.1's transcript (from a real cronbot run, trimmed).
const bashStarted = (id: string): object => ({
  type: 'user',
  message: {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        content: `Command running in background with ID: ${id}.`,
      },
    ],
  },
  toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id },
});
const monitorStarted = (id: string): object => ({
  type: 'user',
  message: {
    role: 'user',
    content: [
      {
        type: 'tool_result',
        tool_use_id: 'toolu_2',
        content: `Monitor started (task ${id}, expires in 20m)`,
      },
    ],
  },
  toolUseResult: { taskId: id, timeoutMs: 1200000, persistent: false },
});
const agentStarted = (id: string): object => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'toolu_3', content: 'Async agent launched' }],
  },
  toolUseResult: { status: 'async_launched', agentId: id, isAsync: true },
});
const workflowStarted = (id: string): object => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'toolu_4', content: 'Workflow started' }],
  },
  toolUseResult: { status: 'async_launched', taskId: id, taskType: 'local_workflow' },
});
const notice = (id: string, status: string | null): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n` +
  (status ? `<status>${status}</status>\n` : '') +
  `<summary>Background command "x" ${status ?? 'event'}</summary>\n</task-notification>`;
const delivered = (id: string, status: string | null): object => ({
  type: 'user',
  message: { role: 'user', content: notice(id, status) },
  origin: { kind: 'task-notification' },
});
const enqueued = (id: string, status: string): object => ({
  type: 'queue-operation',
  operation: 'enqueue',
  content: notice(id, status),
});
const stopped = (id: string): object => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'toolu_5', content: 'stopped' }],
  },
  toolUseResult: {
    message: `Successfully stopped task: ${id} (sleep 100)`,
    task_id: id,
    task_type: 'local_bash',
  },
});
const text = (s: string): object => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: s }] },
});

const jsonl = (...entries: (object | string)[]): string =>
  entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n');

test('a turn that ends waiting on a background command and a Monitor has both pending', () => {
  const t = jsonl(bashStarted('bhx'), monitorStarted('bup'), text('Waiting for `cl` to finish.'));
  assert.deepEqual(pendingBackgroundTasks(t), ['bhx', 'bup']);
});

test('a delivered notification ends its task; a queued one does too', () => {
  const t = jsonl(
    bashStarted('bhx'),
    monitorStarted('bup'),
    delivered('bhx', 'completed'),
    enqueued('bup', 'completed'),
  );
  assert.deepEqual(pendingBackgroundTasks(t), []);
});

test('failed and killed end a task; a statusless Monitor event does not', () => {
  const t = jsonl(
    bashStarted('a'),
    bashStarted('b'),
    monitorStarted('m'),
    delivered('a', 'failed'),
    delivered('b', 'killed'),
    delivered('m', null),
  );
  assert.deepEqual(pendingBackgroundTasks(t), ['m']);
});

test('a Monitor that expires has ended, though its notice carries no status', () => {
  const expired =
    '<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "pull"</summary>\n' +
    '<event>[Monitor expired after 15m with no events delivered. Re-arm it if you still need the watch.]</event>\n' +
    '</task-notification>';
  const t = jsonl(monitorStarted('m1'), {
    type: 'queue-operation',
    operation: 'enqueue',
    content: expired,
  });
  assert.deepEqual(pendingBackgroundTasks(t), []);
});

test('a notice delivered mid-turn as a queued command ends its task', () => {
  const queued = {
    type: 'attachment',
    attachment: { type: 'queued_command', prompt: notice('q1', 'completed') },
  };
  assert.deepEqual(pendingBackgroundTasks(jsonl(bashStarted('q1'), queued)), []);
});

test('async agents and workflows count; TaskStop ends a task', () => {
  const t = jsonl(agentStarted('a88'), workflowStarted('w0r'), bashStarted('b1'), stopped('b1'));
  assert.deepEqual(pendingBackgroundTasks(t), ['a88', 'w0r']);
  assert.deepEqual(
    pendingBackgroundTasks(jsonl(agentStarted('a88'), delivered('a88', 'completed'))),
    [],
  );
});

test("a finished foreground command, a sync agent, and a subagent's own tasks are not pending", () => {
  const t = jsonl(
    {
      type: 'user',
      message: { role: 'user', content: [] },
      toolUseResult: { stdout: 'ok', stderr: '', interrupted: false },
    },
    {
      type: 'user',
      message: { role: 'user', content: [] },
      toolUseResult: { status: 'completed', agentId: 'sync1', content: [] },
    },
    { ...bashStarted('side'), isSidechain: true },
  );
  assert.deepEqual(pendingBackgroundTasks(t), []);
});

test('only structured results start a task: quoted notification text never does', () => {
  const quoted = {
    type: 'user',
    message: { role: 'user', content: 'see Command running in background with ID: zzz' },
  };
  assert.deepEqual(pendingBackgroundTasks(jsonl(quoted, text(notice('zzz', null)))), []);
});

test('garbage and blank lines are skipped', () => {
  assert.deepEqual(
    pendingBackgroundTasks(jsonl('not json', '', '[1,2]', bashStarted('x'), '{"cut')),
    ['x'],
  );
  assert.deepEqual(pendingBackgroundTasks(''), []);
});
