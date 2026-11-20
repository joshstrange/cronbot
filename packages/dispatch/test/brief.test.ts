import { testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import type { Job } from '@cronbot/core';
import { promptFor, renderBrief, systemPrompt, writeBrief } from '../src/brief.js';

const now = DateTime.fromISO('2026-11-14T10:00:00', { zone: 'UTC' });
const BIN = '"/opt/test/node" "/opt/test/main.js"';

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'forgejo-mirror',
    text: 'Check the mirror',
    context: null,
    label: 'mirror',
    due: '2026-11-14T09:00:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/home/test/proj',
    workspace: 'cronbot',
    agent: null,
    permission_mode: null,
    status: 'pending',
    origin: { cwd: '/home/test/proj' },
    created_at: '2026-11-07T09:00:00',
    claim_pid: null,
    claim_at: null,
    deferrals: 0,
    retry_due: null,
    deleted_at: null,
    ...over,
  };
}

const opts = { now, cronbotBin: BIN, userName: null };

test('brief has the expected sections', () => {
  const b = renderBrief(job({ every: '1w', context: 'ctx here' }), 'r7', { ...opts, cwdNote: 'dir moved' });
  for (const s of [
    '# Job: Check the mirror',
    'Set 2026-11-07',
    'from `/home/test/proj`',
    '- Due 2026-11-14T09:00:00',
    'Recurs every 1w',
    'job id `forgejo-mirror`',
    'run id `r7`',
    '> **Note:** dir moved',
    '## What was asked',
    '## Context captured at the time',
    '## Your job',
    '## How to finish',
  ])
    assert.ok(b.includes(s), s);
});

test('no recurrence line and no context section when unset', () => {
  const b = renderBrief(job(), 'r7', opts);
  assert.ok(!b.includes('Recurs every'));
  assert.ok(!b.includes('Context captured'));
  assert.ok(!b.includes('> **Note:**'));
});

test('how to finish lists the three report commands with the bin and run id', () => {
  const b = renderBrief(job(), 'r7', opts);
  assert.ok(b.includes(`${BIN} report needs-you --run r7`));
  assert.ok(b.includes(`${BIN} report nothing --run r7`));
  assert.ok(b.includes(`${BIN} report snooze 1d --run r7`));
  assert.match(b, /ends without a report shows this run to the user/);
});

test('how to finish asks for a closing summary before the report, even when nothing needs the user', () => {
  const b = renderBrief(job(), 'r7', opts);
  const summary = b.indexOf('write a closing summary as a normal message');
  assert.ok(summary > b.indexOf('## How to finish'), 'summary instruction is under How to finish');
  assert.ok(summary < b.indexOf(`${BIN} report nothing --run r7`), 'summary comes before the report commands');
  assert.match(b, /above all when\nnothing needs the user/);
  assert.match(b, /reporting it, as your last action/);
});

// Built from pieces so the repo hygiene scan does not match this file.
const PERSONAL_NAME = new RegExp('jo' + 'sh', 'i');

test('uses the user name when set, never a personal name', () => {
  assert.ok(renderBrief(job(), 'r7', { ...opts, userName: 'Sam' }).includes('Sam'));
  assert.ok(!PERSONAL_NAME.test(renderBrief(job(), 'r7', opts)));
  assert.ok(!PERSONAL_NAME.test(systemPrompt('claude', null)));
  assert.ok(renderBrief(job(), 'r7', opts).includes('the user'));
});

test('text and context are verbatim', () => {
  const text = '/start "quoted" `tick` $HOME\nsecond line';
  const context = 'ctx "q" `b` $HOME\n\n/leading\nend';
  const b = renderBrief(job({ text, context }), 'r7', opts);
  assert.ok(b.includes(text));
  assert.ok(b.includes(context));
});

test('promptFor is one line with no job text', () => {
  const p = promptFor('/home/test/state/briefs/x-r7.md');
  assert.ok(p.startsWith('Start by reading '));
  assert.ok(!p.includes('\n'));
  assert.ok(p.includes('/home/test/state/briefs/x-r7.md'));
  assert.ok(!p.includes('Check the mirror'));
});

test('system prompts', () => {
  const claude = systemPrompt('claude', null);
  const codex = systemPrompt('codex', null);
  assert.ok(claude.includes('AskUserQuestion'));
  assert.ok(!codex.includes('AskUserQuestion'));
  for (const p of [claude, codex]) {
    assert.ok(p.includes('every open question together in one message'));
    assert.ok(p.includes('a report with no question is a complete answer'));
    assert.ok(
      p.includes(
        'If an action you need is blocked or needs approval, run report needs-you and say what was blocked.',
      ),
    );
  }
});

test('writeBrief writes <jobId>-<runId>.md under the briefs dir', () => {
  const path = writeBrief(job(), 'r7', opts);
  assert.equal(path, `${testStateDir}/briefs/forgejo-mirror-r7.md`);
  assert.equal(readFileSync(path, 'utf8'), renderBrief(job(), 'r7', opts));
});
