import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CompatReminderSchema,
  CreateJobSchema,
  EditJobSchema,
  JobSchema,
  ReportSchema,
  RUN_HEADER,
  RunSchema,
} from '../src/index.js';

const job = {
  id: 'j-20261114-a1b2c3',
  text: 'check the build',
  context: null,
  label: 'check-the-build',
  due: '2026-11-15T09:00:00',
  tz: 'America/New_York',
  every: '1w',
  until: null,
  cwd: '/home/test/project',
  workspace: 'cronbot',
  status: 'pending',
  origin: { tool: 'cli', cwd: '/home/test', session_id: null, git_branch: 'main' },
  created_at: '2026-11-14T10:00:00',
  claim: null,
  deferrals: 0,
  agent: null,
  permission_mode: 'plan',
  retry_due: '2026-11-14T15:00:00',
  deleted_at: null,
  derived: {
    due_instant: '2026-11-15T09:00:00-05:00',
    due_epoch_ms: 1_794_754_800_000,
    next_fire_instant: '2026-11-14T15:00:00-05:00',
    next_fire_epoch_ms: 1_794_700_800_000,
    relative: 'in 5h',
    overdue: false,
    cwd_exists: true,
    cwd_trusted: true,
  },
};

test('a realistic decorated job parses', () => {
  assert.equal(JobSchema.parse(job).retry_due, '2026-11-14T15:00:00');
  assert.equal(
    JobSchema.parse({ ...job, status: 'awaiting_approval' }).status,
    'awaiting_approval',
  );
});

test('a job with an unresolvable zone parses with only error + cwd fields', () => {
  const row = {
    ...job,
    derived: { error: 'RangeError: bad zone', cwd_exists: false, cwd_trusted: false },
  };
  assert.equal(JobSchema.parse(row).derived.error, 'RangeError: bad zone');
});

test('a malformed job names the field', () => {
  const r = JobSchema.safeParse({ ...job, due: 5 });
  assert.ok(!r.success);
  assert.deepEqual(r.error.issues[0]?.path, ['due']);
});

test('EditJobSchema rejects an unknown key by name', () => {
  const r = EditJobSchema.safeParse({ txet: 'oops' });
  assert.ok(!r.success);
  assert.match(r.error.issues[0]?.message ?? '', /txet/);
});

test('EditJobSchema and CreateJobSchema reject derived', () => {
  for (const schema of [EditJobSchema, CreateJobSchema]) {
    const r = schema.safeParse({ text: 'x', derived: {} });
    assert.ok(!r.success);
    assert.match(r.error.issues[0]?.message ?? '', /derived/);
  }
});

test('null clears a field, and absent leaves it', () => {
  const patch = EditJobSchema.parse({ every: null, agent: null, permission_mode: null });
  assert.equal(patch.every, null);
  assert.ok(!('until' in patch));
});

test('CreateJobSchema accepts agent and permission_mode, and rejects bad ones', () => {
  assert.ok(
    CreateJobSchema.safeParse({ text: 'x', in: '1h', cwd: '/home/test', agent: 'codex' }).success,
  );
  assert.ok(!CreateJobSchema.safeParse({ text: 'x', agent: 'gpt' }).success);
  assert.ok(!CreateJobSchema.safeParse({ text: 'x', permission_mode: 'yolo' }).success);
});

test('ReportSchema requires for on snooze', () => {
  assert.ok(!ReportSchema.safeParse({ outcome: 'snooze', reason: 'in review' }).success);
  const ok = ReportSchema.parse({ outcome: 'snooze', for: '1d', reason: 'in review' });
  assert.equal(ok.outcome === 'snooze' && ok.for, '1d');
  assert.ok(ReportSchema.safeParse({ outcome: 'needs_you', summary: 'blocked' }).success);
  assert.ok(ReportSchema.safeParse({ outcome: 'nothing', reason: 'quiet' }).success);
});

test('ReportSchema rejects any other outcome', () => {
  assert.ok(!ReportSchema.safeParse({ outcome: 'done', reason: 'x' }).success);
  assert.ok(!ReportSchema.safeParse({ outcome: 'nothing', for: '1d' }).success);
});

test('CompatReminderSchema parses a legacy record', () => {
  const legacy = {
    id: 'r-20260101-abc123',
    text: 'water the plants',
    context: '',
    label: 'water-the-plants',
    due: '2026-01-02T09:00:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/home/test/house',
    workspace: 'Reminders',
    status: 'done',
    origin: { tool: 'cli', cwd: '/home/test', session_id: null, git_branch: null },
    created_at: '2026-01-01T08:00:00',
    claim: { pid: 4242, at: '2026-01-02T09:00:01' },
    deferrals: 0,
    fires: [{ at: '2026-01-02T09:00:02', outcome: 'tab', detail: 'opened' }],
    derived: { due_instant: '2026-01-02T09:00:00+00:00', cwd_exists: false, cwd_trusted: false },
  };
  assert.equal(CompatReminderSchema.parse(legacy).fires[0]?.outcome, 'tab');
});

test('RunSchema parses a run', () => {
  const run = RunSchema.parse({
    id: 'run1',
    job_id: 'j-1',
    agent: 'claude',
    occurrence: '2026-11-15T09:00:00',
    started_at: '2026-11-15T09:00:01',
    ended_at: null,
    state: 'running',
    promoted_at: null,
    reason: null,
    summary: null,
    snooze_until: null,
    session_id: null,
    terminal: null,
    agent_name: null,
    tab_label: null,
    brief_path: null,
    legacy: false,
  });
  assert.equal(run.state, 'running');
});

test('RUN_HEADER', () => {
  assert.equal(RUN_HEADER, 'X-Cronbot-Run');
});

test('a job with no recorded origin parses, and create may carry one', () => {
  assert.equal(JobSchema.parse({ ...job, origin: null }).origin, null);
  const create = CreateJobSchema.parse({
    text: 'x',
    in: '1h',
    cwd: '/home/test',
    origin: { tool: 'cli', cwd: '/home/test' },
  });
  assert.equal(create.origin?.tool, 'cli');
  const nullOrigin = { text: 'x', in: '1h', cwd: '/home/test', origin: null };
  assert.ok(!CreateJobSchema.safeParse(nullOrigin).success, 'a creator always has an origin');
});

test('ReportSchema accepts if_unreported with a raw hook payload and a session id', () => {
  const r = ReportSchema.parse({ outcome: 'if_unreported', hook_raw: '{"session_id":"s1"}' });
  assert.equal(r.outcome, 'if_unreported');
  assert.equal(r.hook_raw, '{"session_id":"s1"}');
  assert.ok(ReportSchema.safeParse({ outcome: 'nothing', session_id: 's1' }).success);
  assert.ok(!ReportSchema.safeParse({ outcome: 'if_unreported', for: '1d' }).success);
});
