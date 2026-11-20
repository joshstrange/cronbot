import { testHome } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAdapter } from '../src/index.js';
import { loadConfig } from '@cronbot/core';
import {
  findClaudeSession,
  MAX_STEP_OUTPUT,
  MAX_TRANSCRIPT_BYTES,
  parseClaudeTranscript,
} from '../src/claude-conversation.js';

delete process.env.CLAUDE_CONFIG_DIR;
const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => readFileSync(join(here, 'fixtures/claude', name), 'utf8');
const CWD = { cwd: '/work/proj' };

test('basic: prompt split off, thinking and bookkeeping skipped, steps paired to results, complete', () => {
  const c = parseClaudeTranscript(fixture('basic.jsonl'), CWD);
  assert.equal(c.prompt, 'Check the build and report.');
  assert.deepEqual(
    c.items.map((i) => i.kind),
    ['message', 'step', 'step', 'message'],
  );
  assert.equal(c.complete, true);
  const [first, bash, read, last] = c.items;
  assert.ok(first && first.kind === 'message' && first.role === 'agent');
  assert.equal(first.text, 'Starting with the build.');
  assert.ok(first.at?.startsWith('2026-11-20'));
  assert.ok(bash && bash.kind === 'step');
  assert.equal(bash.tool, 'Bash');
  assert.equal(bash.title, 'Build the project');
  assert.equal(bash.output, 'build ok');
  assert.equal(bash.is_error, false);
  assert.match(bash.input, /npm run build/);
  assert.ok(read && read.kind === 'step');
  assert.equal(read.title, 'Read src/a.ts');
  assert.equal(read.output, 'const a = 1;');
  assert.ok(last && last.kind === 'message');
  assert.equal(last.text, 'The build passes.');
  assert.ok(!JSON.stringify(c).includes('secret pondering'));
  assert.ok(!JSON.stringify(c).includes('ignored meta'));
});

test('cut-off: bad last line skipped, everything before kept, complete false, last step output null', () => {
  const c = parseClaudeTranscript(fixture('cut-off.jsonl'), CWD);
  assert.equal(c.prompt, 'Do the thing.');
  assert.deepEqual(
    c.items.map((i) => i.kind),
    ['message', 'step'],
  );
  assert.equal(c.complete, false);
  const step = c.items[1];
  assert.ok(step && step.kind === 'step');
  assert.equal(step.output, null);
  assert.equal(step.title, 'Ran sleep 100');
});

test('tool error: is_error true; output cut to 16384 chars with output_truncated', () => {
  const c = parseClaudeTranscript(fixture('tool-error.jsonl'), CWD);
  const step = c.items[0];
  assert.ok(step && step.kind === 'step');
  assert.equal(step.is_error, true);
  assert.equal(step.output?.length, MAX_STEP_OUTPUT);
  assert.equal(MAX_STEP_OUTPUT, 16384);
  assert.equal(step.output_truncated, true);
  assert.equal(c.complete, true);
});

test('sidechain entries are left out', () => {
  const c = parseClaudeTranscript(fixture('sidechain.jsonl'), CWD);
  const text = JSON.stringify(c);
  assert.ok(!text.includes('sub-agent'));
  assert.equal(c.prompt, 'Review it.');
  assert.deepEqual(
    c.items.map((i) => (i.kind === 'message' ? i.text : '')),
    ['Delegating.', 'Done.'],
  );
});

test('auto-compaction summaries and transcript-only user entries are left out', () => {
  const c = parseClaudeTranscript(fixture('compaction.jsonl'), CWD);
  const text = JSON.stringify(c);
  assert.ok(!text.includes('continued from a previous conversation'));
  assert.ok(!text.includes('transcript-only'));
  assert.equal(c.prompt, 'Sweep the logs.');
  assert.deepEqual(
    c.items.map((i) => (i.kind === 'message' ? i.text : '')),
    ['Reading them.', 'Nothing new.'],
  );
});

test('isMeta user entries and wrapped text are skipped', () => {
  const line = (content: unknown, extra: object = {}): string =>
    JSON.stringify({
      type: 'user',
      timestamp: 't',
      isSidechain: false,
      message: { role: 'user', content },
      ...extra,
    });
  const text = [
    line('<system-reminder>x</system-reminder>'),
    line('<command-name>/clear</command-name>'),
    line('<local-command-stdout>y</local-command-stdout>'),
    line('meta text', { isMeta: true }),
    line('the real prompt'),
    line([
      { type: 'text', text: '<system-reminder>z</system-reminder>' },
      { type: 'text', text: 'a follow-up' },
    ]),
  ].join('\n');
  const c = parseClaudeTranscript(text, CWD);
  assert.equal(c.prompt, 'the real prompt');
  assert.deepEqual(c.items, [{ kind: 'message', role: 'user', text: 'a follow-up', at: 't' }]);
  assert.equal(c.complete, false);
});

test('tool_result content given as an array of text blocks is joined; an image block reads "[image]"', () => {
  const asst = JSON.stringify({
    type: 'assistant',
    timestamp: 't',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'z', name: 'Grep', input: { pattern: 'x' } }],
    },
  });
  const result = JSON.stringify({
    type: 'user',
    timestamp: 't',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'z',
          content: [
            { type: 'text', text: 'one' },
            { type: 'image', source: {} },
            { type: 'text', text: 'two' },
          ],
        },
      ],
    },
  });
  const c = parseClaudeTranscript(`${asst}\n${result}\n`, CWD);
  const step = c.items[0];
  assert.ok(step && step.kind === 'step');
  assert.equal(step.output, 'one\n[image]\ntwo');
  assert.equal(step.title, 'Grep');
  assert.equal(c.prompt, null);
});

test('findClaudeSession finds projects/*/<id>.jsonl and refuses ids with anything but [A-Za-z0-9-]', () => {
  const dir = join(testHome, 'cfg');
  const file = join(dir, 'projects', '-work-proj', 'abc-123.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{}\n');
  assert.equal(findClaudeSession('abc-123', dir), file);
  assert.equal(findClaudeSession('nope', dir), null);
  for (const bad of ['../../etc/passwd', 'a/b', '', 'a.b'])
    assert.equal(findClaudeSession(bad, dir), null);
  assert.equal(findClaudeSession('abc-123', join(dir, 'missing')), null);
});

test('readConversation: missing, over 32 MB, unreadable, and a good read', () => {
  const dir = join(testHome, 'cfg2');
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const adapter = getAdapter('claude', loadConfig(join(testHome, 'no-such.toml')));
    assert.ok(adapter.readConversation);
    const read = adapter.readConversation.bind(adapter);
    assert.deepEqual(read('gone-1', CWD), {
      conversation: null,
      reason: "Claude's saved conversation for this run is gone.",
    });
    const proj = join(dir, 'projects', '-work-proj');
    mkdirSync(proj, { recursive: true });
    const big = join(proj, 'big-1.jsonl');
    writeFileSync(big, '');
    truncateSync(big, MAX_TRANSCRIPT_BYTES + 1);
    const tooBig = read('big-1', CWD);
    assert.equal(tooBig.conversation, null);
    assert.match(
      tooBig.reason ?? '',
      /^This conversation is too large to show here \(\d+(\.\d+)? MB\)\. Open it with the resume command\.$/,
    );
    // A directory where the file should be: exists, but cannot be read.
    mkdirSync(join(proj, 'dir-1.jsonl'));
    assert.deepEqual(read('dir-1', CWD), {
      conversation: null,
      reason: "Claude's saved conversation couldn't be read.",
    });
    writeFileSync(join(proj, 'ok-1.jsonl'), fixture('basic.jsonl'));
    const ok = read('ok-1', CWD);
    assert.equal(ok.reason, null);
    assert.equal(ok.conversation?.complete, true);
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});
