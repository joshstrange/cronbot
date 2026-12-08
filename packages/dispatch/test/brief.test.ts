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
    kind: 'check',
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

// --- an ask's brief -------------------------------------------------------------

const askJob = (over: Partial<Job> = {}) =>
  job({
    kind: 'ask',
    text: 'check the nightly build in cronbot tomorrow at 9',
    label: 'ask-check-nightly',
    cwd: '/home/test',
    origin: { tool: 'web' },
    created_at: '2026-11-14T09:59:30Z',
    ...over,
  });

test("an ask's brief asks for a job to be scheduled, not the check itself", () => {
  const b = renderBrief(askJob(), 'r9', {
    ...opts,
    userName: 'Sam',
    folders: ['/home/test/code/cronbot', '/home/test/code/site'],
    skillPath: '/opt/cronbot/skills/cronbot/SKILL.md',
  });
  for (const s of [
    '# Ask: schedule a follow-up',
    'through web',
    'It is now Saturday 2026-11-14 10:00 (UTC)',
    'You started in `/home/test`',
    'run id `r9`',
    '## What Sam asked for',
    'check the nightly build in cronbot tomorrow at 9',
    'You are not here to do what it asks',
    'Read /opt/cronbot/skills/cronbot/SKILL.md',
    `Run cronbot as \`${BIN}\``,
    'Do not\n   use `pwd`',
    '## Guess; do not ask',
    'Never ask about the time.',
    'Never ask about the folder.',
    `\`${BIN} list\``,
    "Quote Sam's words exactly",
    'ask one question, about only that',
    '- `/home/test/code/cronbot`',
    '- `/home/test/code/site`',
    `${BIN} report nothing --run r9 --reason "Scheduled`,
    'guessed <...>',
    `${BIN} report needs-you --run r9`,
  ])
    assert.ok(b.includes(s), s);
  assert.ok(!b.includes('report snooze'), 'an ask has nothing to snooze');
  assert.ok(!b.includes('every question together'), 'an ask never bundles questions');
  assert.ok(!b.includes('## Your job\n\n1. Restate'), 'not the check brief');
});

test("an ask's brief without the skill points at add --help, and lists no folders when there are none", () => {
  const b = renderBrief(askJob(), 'r9', opts);
  assert.ok(b.includes(`Read \`${BIN} add --help\``));
  assert.ok(!b.includes('## Folders'));
  assert.ok(b.includes('The user wrote this'));
});

test("an ask's prompt and system prompt are about scheduling", () => {
  assert.match(promptFor('/b/ask.md', 'ask'), /^Start by reading \/b\/ask\.md - that file is a request to schedule/);
  assert.match(promptFor('/b/ask.md', 'ask'), /do not do the follow-up itself/);
  assert.match(promptFor('/b/ask.md', 'ask'), /schedule your best guess/);
  assert.doesNotMatch(promptFor('/b/ask.md', 'ask'), /ask everything at once/);
  assert.match(promptFor('/b/job.md'), /that file is the job you are here for/);
  const sys = systemPrompt('claude', null, 'ask');
  assert.match(sys, /into a scheduled cronbot job/);
  assert.match(sys, /Never ask about the time or the folder/);
  assert.match(sys, /ask one question with AskUserQuestion/);
  assert.doesNotMatch(sys, /every open question/);
  assert.doesNotMatch(systemPrompt('claude', null), /scheduled cronbot job/);
});
