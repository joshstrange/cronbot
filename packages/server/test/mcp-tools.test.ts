import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { loadConfig, openDb } from '@cronbot/core';
import { makeCtx } from '@cronbot/dispatch';
import { useStubs } from '@cronbot/testkit';
import { addJob, callTool, listJobs, toolDefinitions } from '../src/mcp/tools.js';

const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: 'America/New_York' });

let count = 0;
/** `dirs` trusted directories (the first is `cwd`), written to the stub `.claude.json`. */
function harness(dirs = 1) {
  count += 1;
  useStubs();
  const dir = mkdtempSync(join(testRoot, `mcp-tools-${count}-`));
  const toml = join(dir, 'config.toml');
  writeFileSync(toml, '');
  const ctx = makeCtx({
    config: loadConfig(toml),
    db: openDb(join(dir, 'cronbot.db')),
    clock: () => START,
    platform: {
      serviceFiles: () => [],
      installCommands: () => [],
      uninstallCommands: () => [],
      restartHint: () => '',
      legacyServicePaths: () => [],
      legacyUninstallCommands: () => [],
      serviceLoaded: async () => true,
      notify: async () => {},
    },
    cronbotBin: '"/opt/test/node" "/opt/test/main.js"',
    log: () => {},
  });
  const trusted = Array.from({ length: dirs }, () => mkdtempSync(join(testHome, 'cwd-')));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({
      projects: Object.fromEntries(trusted.map((d) => [d, { hasTrustDialogAccepted: true }])),
    }),
  );
  return { ctx, cwd: trusted[0] as string };
}

const base = (cwd: string) => ({ text: 'check the mirror', cwd, context: 'Look at mirror.ts.' });

test('toolDefinitions names', () => {
  assert.deepEqual(
    toolDefinitions.map((t) => t.name),
    ['list_jobs', 'add_job'],
  );
  const add = toolDefinitions[1];
  assert.deepEqual(add?.inputSchema.required, ['text', 'cwd', 'context']);
  assert.equal(add?.inputSchema.additionalProperties, false);
});

test('add_job creates a pending job with origin mcp', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d' });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.startsWith('Scheduled: '));
  assert.ok(r.text.includes('Tell the user the resolved date and time'));
  const jobs = h.ctx.jobs.list();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.status, 'pending');
  assert.deepEqual(jobs[0]?.origin, { tool: 'mcp' });
});

test('add_job refuses both in and at', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d', at: '2026-12-01' });
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('not both'));
  assert.equal(h.ctx.jobs.list().length, 0);
});

test('add_job refuses neither in nor at', () => {
  const h = harness();
  const r = addJob(h.ctx, base(h.cwd));
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('next Tuesday'));
});

test('add_job refuses a phrase in at', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base(h.cwd), at: 'next tuesday' });
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('Relative times go in `in`'));
});

test('add_job treats a blank or null in/at/every as absent', () => {
  const h = harness();
  assert.equal(addJob(h.ctx, { ...base(h.cwd), in: '3d', at: '' }).isError, false);
  assert.equal(addJob(h.ctx, { ...base(h.cwd), in: '', at: '2026-12-01' }).isError, false);
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d', every: '' });
  assert.equal(r.isError, false);
  assert.ok(!r.text.includes('Repeats'));
  assert.equal(addJob(h.ctx, { ...base(h.cwd), in: '3d', at: null, every: null }).isError, false);
  const none = addJob(h.ctx, { ...base(h.cwd), in: '  ', at: '' });
  assert.equal(none.isError, true);
  assert.ok(none.text.includes('Pass one of `in`'));
});

test('add_job accepts one-digit hours in at', () => {
  const h = harness();
  for (const at of ['9:30', '2026-11-20 9:30', '2026-11-20T9:30']) {
    const r = addJob(h.ctx, { ...base(h.cwd), at });
    assert.equal(r.isError, false, `${at}: ${r.text}`);
  }
  assert.equal(addJob(h.ctx, { ...base(h.cwd), at: 'next tuesday' }).isError, true);
});

test('add_job refuses a relative cwd', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base('relative/dir'), in: '3d' });
  assert.equal(r.isError, true);
  assert.ok(
    r.text.includes(
      '`cwd` must be an absolute path; got "relative/dir". Call list_jobs to see the directories in use.',
    ),
  );
});

test('add_job refuses a missing cwd directory', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base('/nonexistent/cronbot-dir'), in: '3d' });
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('is not a directory'));
  assert.ok(r.text.includes('is not a directory. Pick a directory from list_jobs.'));
});

test('add_job creates in an untrusted cwd with a warning', () => {
  const h = harness();
  const other = mkdtempSync(join(testHome, 'untrusted-'));
  const r = addJob(h.ctx, { ...base(other), in: '3d' });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.includes('Warning:'));
});

test('add_job refuses every under an hour', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d', every: '30m' });
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('at least 1h'));
});

test('add_job refuses an unknown field', () => {
  const h = harness();
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d', agent: 'codex' });
  assert.equal(r.isError, true);
  assert.ok(r.text.includes('Unknown field `agent`'));
});

test('add_job requires text, cwd and context', () => {
  const h = harness();
  const r = addJob(h.ctx, { text: 'x', context: 'y', in: '3d' });
  assert.equal(r.isError, true);
  assert.ok(r.text.startsWith('`cwd` is required.'));
  assert.ok(r.text.includes('Call list_jobs'));
});

test('list_jobs empty', () => {
  const h = harness();
  const r = listJobs(h.ctx, {});
  assert.equal(r.isError, false);
  assert.ok(r.text.startsWith('Nothing scheduled.'));
  assert.ok(r.text.includes('Directories a job can open in'));
  assert.ok(r.text.includes(h.cwd));
});

test('list_jobs shows a job and caps directories at 12', () => {
  const h = harness(14);
  assert.equal(addJob(h.ctx, { ...base(h.cwd), in: '3d' }).isError, false);
  const r = listJobs(h.ctx, {});
  assert.ok(r.text.startsWith('1 job:'));
  assert.ok(r.text.includes('…and 2 more.'));
  assert.ok(r.text.includes('  runs '));
  assert.ok(r.text.includes(` in ${h.cwd}`));
});

test('list_jobs all includes done jobs', () => {
  const h = harness();
  addJob(h.ctx, { ...base(h.cwd), in: '3d' });
  const [job] = h.ctx.jobs.list();
  h.ctx.jobs.done(job?.id as string);
  assert.ok(listJobs(h.ctx, {}).text.startsWith('Nothing scheduled.'));
  const all = listJobs(h.ctx, { all: true });
  assert.ok(all.text.startsWith('1 job:'));
  assert.ok(all.text.includes('status: done'));
});

test('callTool unknown name returns null', () => {
  const h = harness();
  assert.equal(callTool(h.ctx, 'nope', {}), null);
});

test('add_job reports a busy store as a retryable tool error', () => {
  const h = harness();
  const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
  h.ctx.jobs.create = () => {
    throw busy;
  };
  const r = addJob(h.ctx, { ...base(h.cwd), in: '3d' });
  assert.deepEqual(r, { text: 'The job store is busy; retry in a moment.', isError: true });
});
