import { testHome, testRoot, testStateDir } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';
import {
  applyReport,
  CLOSE_RETRY_MS,
  type Db,
  Forbidden,
  instant,
  type Job,
  loadConfig,
  openDb,
  paths,
  PROMOTE_HOLD_MINUTES,
  type Run,
} from '@cronbot/core';
import type { NotifyOptions, Platform } from '@cronbot/platform';
import { type Stubs, useStubs } from '@cronbot/testkit';
import { type Ctx, makeCtx, resolveCronbotBin } from '../src/ctx.js';
import { degrade } from '../src/degrade.js';
import { drainInbox, INBOX_RECLAIM_MS, queueReport } from '../src/inbox.js';
import { hcNameFor, launch, tabLabelFor } from '../src/launch.js';
import { handleReport } from '../src/report.js';
import {
  armQuietClose,
  MAX_PROMOTE_DEFERRALS,
  MAX_PROMOTED_PER_SPACE,
  promote,
  quietClose,
} from '../src/promote.js';
import { fire, tick, tryLock } from '../src/tick.js';

const ZONE = 'America/New_York';
const BIN = '"/opt/test/node" "/opt/test/main.js"';
const AGENT_STUB = fileURLToPath(
  new URL('../stubs/agent', import.meta.resolve('@cronbot/testkit')),
);
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: ZONE });
const NAME_RE = /^[a-z0-9_-]{1,32}$/;

delete process.env['CODEX_HOME'];
chmodSync(AGENT_STUB, 0o755);

interface Harness {
  ctx: Ctx;
  db: Db;
  stubs: Stubs;
  notes: NotifyOptions[];
  logs: string[];
  clock: { now: DateTime };
  cwd: string;
  dir: string;
  /** A job due an hour ago (a one-off unless `every` is given). */
  due(extra?: Record<string, unknown>): Job;
  job(id: string): Job;
  set(id: string, fields: Record<string, string | number | null>): void;
  setRun(id: string, fields: Record<string, string | number | null>): void;
  hcRuns(): string[][];
  appCalls(): string[][];
}

let harnessCount = 0;

function harness(opts: { config?: string; claudeCommand?: string } = {}): Harness {
  harnessCount += 1;
  const stubs = useStubs();
  const dir = mkdtempSync(join(testRoot, `dispatch-${harnessCount}-`));
  const configFile = join(dir, 'config.toml');
  writeFileSync(
    configFile,
    `${opts.config ?? ''}\n[agents.claude]\ncommand = ${JSON.stringify(opts.claudeCommand ?? AGENT_STUB)}\n` +
      `[agents.codex]\ncommand = ${JSON.stringify(AGENT_STUB)}\n`,
  );
  const config = loadConfig(configFile);
  const db = openDb(join(dir, 'cronbot.db'));
  const clock = { now: START };
  const notes: NotifyOptions[] = [];
  const logs: string[] = [];
  const platform: Platform = {
    serviceFiles: () => [],
    installCommands: () => [],
    uninstallCommands: () => [],
    restartHint: () => '',
    serviceLoaded: async () => true,
    notify: async (o) => {
      notes.push(o);
    },
  };
  const ctx = makeCtx({
    config,
    db,
    clock: () => clock.now,
    platform,
    cronbotBin: BIN,
    log: (m) => logs.push(m),
  });
  const cwd = mkdtempSync(join(dir, 'cwd-'));
  const update = (table: string, id: string, fields: Record<string, string | number | null>) => {
    const keys = Object.keys(fields);
    db.raw
      .prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => fields[k] ?? null), id);
  };
  return {
    ctx,
    db,
    stubs,
    notes,
    logs,
    clock,
    cwd,
    dir,
    due(extra = {}) {
      return ctx.jobs.create({
        text: 'Check the mirror',
        label: 'mirror',
        at: '2026-11-14 08:00',
        cwd,
        tz: ZONE,
        ...extra,
      }).job;
    },
    job: (id) => ctx.jobs.get(id),
    set: (id, fields) => update('jobs', id, fields),
    setRun: (id, fields) => update('runs', id, fields),
    hcRuns: () =>
      stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'connect' && c[2] === 'terminal.run'),
    appCalls: () => stubs.calls().filter((c) => c[0] === 'herdr-app'),
  };
}

interface RunParams {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  name: string;
  no_parent: boolean;
  outlive_parent: boolean;
  rm: boolean;
  keep?: boolean;
}

/** What a logged `terminal.run` call asked hc for. */
const runOf = (call: string[] | undefined): RunParams =>
  JSON.parse((call as string[])[3] as string) as RunParams;

/** Notification titles so far (a function, so earlier asserts don't narrow the array). */
const titles = (h: Harness): string[] => h.notes.map((n) => n.title);
const argOf = (call: string[], flag: string) => call[call.indexOf(flag) + 1];

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Run with an agent config in the test HOME, then remove it. */
async function withAgentConfigs<T>(
  files: { claude?: unknown; codex?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const claude = join(testHome, '.claude.json');
  const codex = join(testHome, '.codex', 'config.toml');
  if (files.claude !== undefined) writeFileSync(claude, JSON.stringify(files.claude));
  if (files.codex !== undefined) {
    mkdirSync(join(testHome, '.codex'), { recursive: true });
    writeFileSync(codex, files.codex);
  }
  try {
    return await fn();
  } finally {
    rmSync(claude, { force: true });
    rmSync(codex, { force: true });
  }
}

// --- launch -------------------------------------------------------------------

test('hidden_launch_has_no_herdr_window_labels_and_sends_no_notification', async () => {
  const h = harness();
  const job = h.due();
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  const run = res.run as Run;

  const [call, ...more] = h.hcRuns();
  assert.ok(call);
  assert.equal(more.length, 0);
  const params = runOf(call);
  assert.equal(params.no_parent, true);
  assert.equal(params.outlive_parent, true);
  assert.equal(params.rm, true);
  assert.ok(!params.keep);
  assert.equal(params.cwd, h.cwd);
  assert.deepEqual(params.labels, {
    cronbot: '1',
    'cronbot.job': job.id,
    'cronbot.run': run.id,
    'cronbot.tab': '⏰ mirror',
  });
  assert.deepEqual(h.appCalls(), [], 'the window is never asked about a hidden run');
  assert.deepEqual(h.notes, []);

  assert.equal(run.state, 'running');
  assert.equal(run.promoted_at, null);
  assert.equal(run.terminal, 't42');
  assert.equal(run.agent_name, 'cron-mirror-11140900');
  assert.equal(run.tab_label, '⏰ mirror');
  assert.equal(run.occurrence, job.due);
  assert.match(run.session_id ?? '', /^[0-9a-f-]{36}$/);
  assert.ok(
    run.brief_path && readFileSync(run.brief_path, 'utf8').includes('# Job: Check the mirror'),
  );
  assert.equal(h.job(job.id).status, 'pending');
});

test('launch_works_with_the_window_closed (hidden needs only hc)', async () => {
  const h = harness();
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  const res = await launch(h.due(), START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  assert.equal(h.hcRuns().length, 1);
});

test('launch_argv_starts_with_the_jobs_agent_and_CRONBOT_RUN_is_in_its_env', async () => {
  const h = harness({ config: 'default_agent = "codex"' });

  // agent null → config.default_agent (codex), at its configured mode.
  const codex = await launch(h.due(), START, h.ctx, { promote: false, consume: true });
  const codexRun = runOf(h.hcRuns()[0]);
  const codexArgv = codexRun.argv;
  // The run id, and the dirs this dispatcher resolved, so the agent's `report`
  // reaches this instance's server with its token whatever env hc starts it in.
  // They go in hc's env, not an `env K=V` prefix: argv[0] must be the agent,
  // or Herdr sees "env" and leaves the run out of its Agents list.
  const pinned = { CRONBOT_STATE_DIR: paths().stateDir, CRONBOT_CONFIG_DIR: paths().configDir };
  assert.deepEqual(codexRun.env, { CRONBOT_RUN: codex.run?.id, ...pinned });
  assert.deepEqual(codexArgv.slice(0, 2), [AGENT_STUB, '--approve-for-me']);
  assert.equal(codex.run?.agent, 'codex');
  // Its sandbox can't reach the server, so its report mailbox is made writable.
  assert.deepEqual(codexArgv.slice(2, 4), ['--add-dir', paths().inbox]);
  assert.equal(statSync(paths().inbox).mode & 0o777, 0o700);

  // The job's own agent, at the job's own (tighter) permission mode.
  const claude = await launch(
    h.due({ text: 'other', label: 'other', agent: 'claude', permission_mode: 'plan' }),
    START,
    h.ctx,
    { promote: false, consume: true },
  );
  const claudeRun = runOf(h.hcRuns()[1]);
  const claudeArgv = claudeRun.argv;
  assert.deepEqual(claudeRun.env, { CRONBOT_RUN: claude.run?.id, ...pinned });
  assert.deepEqual(claudeArgv.slice(0, 3), [AGENT_STUB, '--permission-mode', 'plan']);
  assert.equal(claude.run?.agent, 'claude');

  // The argv really starts the agent, with the run id in its environment once
  // hc layers `env` over its own (which has none of cronbot's variables).
  const agentLog = join(h.dir, 'agent.jsonl');
  const herdrEnv: NodeJS.ProcessEnv = { ...process.env, STUB_AGENT_LOG: agentLog };
  delete herdrEnv['CRONBOT_STATE_DIR'];
  delete herdrEnv['CRONBOT_CONFIG_DIR'];
  delete herdrEnv['CRONBOT_RUN'];
  Object.assign(herdrEnv, claudeRun.env);
  const child = spawn(claudeArgv[0] as string, claudeArgv.slice(1), {
    cwd: h.cwd,
    env: herdrEnv,
    stdio: 'ignore',
  });
  try {
    await until(() => existsSync(agentLog) && readFileSync(agentLog, 'utf8').includes('\n'));
  } finally {
    child.kill();
  }
  const started = JSON.parse(readFileSync(agentLog, 'utf8').trim()) as Record<string, unknown>;
  assert.equal(started['cronbot_run'], claude.run?.id);
  assert.equal(started['state_dir'], paths().stateDir);
  assert.equal(started['config_dir'], paths().configDir);
  assert.equal(started['cwd'], h.cwd);
});

test('the agent command is resolved to an absolute path on the dispatcher PATH', async () => {
  // A bare command that lives in ~/.local/bin, which only setupPath() adds.
  const bin = join(testHome, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  const link = join(bin, 'cronbot-test-agent');
  if (!existsSync(link)) symlinkSync(AGENT_STUB, link);
  const h = harness({ claudeCommand: 'cronbot-test-agent' });
  const job = h.due();
  const saved = process.env['PATH'];
  // A launchd-like PATH (plus node, which the hc stub runs on).
  process.env['PATH'] = `${dirname(process.execPath)}:/usr/bin:/bin`;
  try {
    const report = await tick(h.ctx);
    assert.equal(report.dispatched[0]?.outcome, 'running');
  } finally {
    process.env['PATH'] = saved;
  }
  // hc starts the program with Herdr's own PATH, so argv must never carry a bare name.
  assert.equal(runOf(h.hcRuns()[0]).argv[0], link);
  assert.equal(h.ctx.runs.listForJob(job.id)[0]?.state, 'running');
});

test('an agent binary that is not on PATH degrades at once, without launching', async () => {
  const h = harness({ claudeCommand: 'cronbot-no-such-agent' });
  const job = h.due();
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'degraded');
  assert.match(res.detail, /^agent binary not found: "cronbot-no-such-agent" /);
  assert.equal(res.run?.state, 'degraded');
  assert.equal(h.hcRuns().length, 0);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  const next = h.due({ text: 'next', label: 'next' });
  const dry: string[] = [];
  await tick(h.ctx, { dryRun: true, print: (l) => dry.push(l) });
  assert.ok(dry.includes(`  would DEGRADE ${next.id}: ${res.detail}`), dry.join('\n'));
});

test('open_tab_with_same_label_skips', async () => {
  const h = harness();
  h.stubs.setLive([{ address: 't9', labels: { cronbot: '1', 'cronbot.tab': '⏰ mirror' } }]);
  const job = h.due();
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'skipped');
  assert.equal(res.detail, 'tab already open (t9)');
  assert.equal(res.run?.state, 'skipped');
  assert.equal(h.hcRuns().length, 0);
  assert.equal(h.job(job.id).status, 'done', 'a skipped one-off is finished (spec §6)');
});

test('recurring_label_carries_the_date_so_yesterday_does_not_block', async () => {
  const h = harness();
  h.stubs.setLive([{ address: 't7', labels: { cronbot: '1', 'cronbot.tab': '⏰ mirror 1113' } }]);
  const job = h.due({ every: '1d' });
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  assert.equal(res.run?.tab_label, '⏰ mirror 1114');

  h.stubs.setLive([{ address: 't6', labels: { cronbot: '1', 'cronbot.tab': '⏰ mirror 1114' } }]);
  assert.equal(
    (await launch(job, START, h.ctx, { promote: false, consume: true })).outcome,
    'skipped',
  );
});

test('untrusted_cwd_degrades_with_agent_specific_help (through a makeCtx-built ctx)', async () => {
  const h = harness();
  await withAgentConfigs({ claude: { projects: {} }, codex: '[projects]\n' }, async () => {
    // makeCtx wires the agents' real trust check into JobStore too.
    const created = h.ctx.jobs.create({ text: 'x', at: '2026-11-14 08:00', cwd: h.cwd, tz: ZONE });
    assert.deepEqual(
      created.warnings.map((w) => w.code),
      ['cwd_untrusted'],
    );

    const claude = await launch(h.due(), START, h.ctx, { promote: false, consume: true });
    assert.equal(claude.outcome, 'degraded');
    assert.match(claude.detail, /^Claude Code has never run in /);
    assert.equal(claude.run?.state, 'degraded');

    const codex = await launch(
      h.due({ text: 'codex job', label: 'codexjob', agent: 'codex' }),
      START,
      h.ctx,
      { promote: false, consume: true },
    );
    assert.equal(codex.outcome, 'degraded');
    assert.match(codex.detail, /^Codex has not been told to trust /);
  });
  assert.equal(h.hcRuns().length, 0);
  assert.deepEqual(titles(h), [
    "⏰ mirror: couldn't open a tab",
    "⏰ codexjob: couldn't open a tab",
  ]);
});

test('missing_cwd_falls_back_to_home_with_note', async () => {
  const h = harness();
  const gone = mkdtempSync(join(h.dir, 'gone-'));
  const job = h.due({ cwd: gone });
  rmSync(gone, { recursive: true });
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  assert.equal(runOf(h.hcRuns()[0]).cwd, testHome);
  const brief = readFileSync(res.run?.brief_path as string, 'utf8');
  assert.ok(brief.includes(`The directory this job was created in (\`${gone}\`) no longer exists`));
});

test('an ask launches with the ask brief, the skill and the folders its agent trusts', async () => {
  const h = harness();
  h.ctx.skillPath = '/opt/cronbot/skills/cronbot/SKILL.md';
  const job = h.due({ kind: 'ask', text: 'check the deploy tomorrow', label: 'ask-deploy' });
  const claude = { projects: { [h.cwd]: { hasTrustDialogAccepted: true } } };
  const res = await withAgentConfigs({ claude }, () =>
    launch(job, START, h.ctx, { promote: false, consume: true }),
  );
  assert.equal(res.outcome, 'running');
  const brief = readFileSync(res.run?.brief_path as string, 'utf8');
  assert.ok(brief.startsWith('# Ask: schedule a follow-up'));
  assert.ok(brief.includes('Read /opt/cronbot/skills/cronbot/SKILL.md'));
  assert.ok(brief.includes(`- \`${realpathSync(h.cwd)}\``), brief);
  assert.ok(runOf(h.hcRuns()[0]).argv.some((a) => a.includes('a request to schedule a follow-up')));
});

test('name_taken_retries_once_with_suffix', async () => {
  const h = harness();
  process.env['STUB_HC_NAME_TAKEN'] = '1';
  const res = await launch(h.due(), START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  const names = h.hcRuns().map((c) => runOf(c).name);
  assert.deepEqual(names, ['cron-mirror-11140900', 'cron-mirror-11140900-2']);
  assert.equal(res.run?.agent_name, 'cron-mirror-11140900-2');
});

test('free_text_label_becomes_a_valid_hc_name', async () => {
  const h = harness();
  const res = await launch(
    h.due({ label: 'Ünïcode Label!! with spaces and a VERY long tail' }),
    START,
    h.ctx,
    { promote: false, consume: true },
  );
  const name = res.run?.agent_name as string;
  assert.match(name, /^cron-[a-z0-9_-]+-11140900$/);
  assert.match(`${name}-2`, NAME_RE, 'even the name_taken retry fits');
  assert.equal(hcNameFor('!!!', START), 'cron-x-11140900');
  assert.match(hcNameFor('a'.repeat(40), START, '-2'), NAME_RE);
});

test('hc_name_keeps_a_17_char_slug_and_the_retry_still_fits_32', async () => {
  const label = 'abcdefghijklmnopqrstuvwxyz';
  assert.equal(hcNameFor(label, START), 'cron-abcdefghijklmnopq-11140900');
  assert.equal(hcNameFor(label, START, '-2'), 'cron-abcdefghijklmnop-11140900-2');
  assert.equal(hcNameFor(label, START, '-2').length, 32);
  assert.equal(hcNameFor('mirror', START, '-2'), 'cron-mirror-11140900-2');

  const h = harness();
  process.env['STUB_HC_NAME_TAKEN'] = '1';
  const res = await launch(h.due({ label }), START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  const names = h.hcRuns().map((c) => runOf(c).name);
  assert.deepEqual(names, ['cron-abcdefghijklmnopq-11140900', 'cron-abcdefghijklmnop-11140900-2']);
  for (const n of names) assert.match(n as string, NAME_RE);
  assert.equal(res.run?.agent_name, 'cron-abcdefghijklmnop-11140900-2');
});

test('an hc run whose answer is lost after the terminal started adopts that terminal', async () => {
  const h = harness();
  process.env['STUB_HC_RUN_GARBLED'] = 'started';
  const job = h.due();
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  const run = h.ctx.runs.get(res.run?.id as string);
  assert.equal(run.state, 'running');
  assert.equal(run.terminal, 't42', 'the orphan is this run, so its reports land on it');
  assert.equal(run.agent_name, 'cron-mirror-11140900');
  assert.equal(run.tab_label, '⏰ mirror');
  assert.ok(run.brief_path);
  assert.deepEqual(
    h.stubs.calls().filter((c) => c[1] === 'kill'),
    [],
  );
});

test('an hc run that failed transiently with no terminal leaves no run row, only a deferral', async () => {
  const h = harness();
  process.env['STUB_HC_RUN_GARBLED'] = 'lost';
  const job = h.due();
  const report = await tick(h.ctx);
  assert.deepEqual(
    report.dispatched.map((d) => [d.outcome, d.runId]),
    [['defer', null]],
  );
  assert.deepEqual(h.ctx.runs.listForJob(job.id), [], 'a deferral is a counter, not a run');
  assert.equal(h.job(job.id).deferrals, 1);
  assert.equal(h.job(job.id).status, 'pending');
});

// --- tick: deferral -------------------------------------------------------------

test('hc_unreachable_defers_and_30_deferrals_degrade', async () => {
  const h = harness();
  const down = join(h.dir, 'hc-down');
  writeFileSync(down, '#!/bin/sh\necho "hc: cannot reach the core" >&2\nexit 2\n');
  chmodSync(down, 0o755);
  process.env['CRONBOT_HC_BIN'] = down;
  const job = h.due();

  const first = await tick(h.ctx);
  assert.deepEqual(
    first.dispatched.map((d) => [d.outcome, d.runId]),
    [['defer', null]],
  );
  assert.equal(h.job(job.id).deferrals, 1);
  assert.equal(h.job(job.id).status, 'pending');
  assert.equal(h.job(job.id).claim_pid, null);
  assert.deepEqual(h.ctx.runs.listForJob(job.id), [], 'a deferral is a counter, not a run');
  assert.deepEqual(h.notes, []);

  h.set(job.id, { deferrals: 29 });
  const last = await tick(h.ctx);
  assert.equal(last.dispatched[0]?.outcome, 'degraded');
  assert.match(last.dispatched[0]?.detail ?? '', /^deferrals exhausted: /);
  const after = h.job(job.id);
  assert.equal(after.status, 'done');
  assert.equal(after.deferrals, 0);
  assert.deepEqual(
    h.ctx.runs.listForJob(job.id).map((r) => r.state),
    ['degraded'],
  );
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);

  await tick(h.ctx);
  assert.equal(h.notes.length, 1, 'fire once, degrade once');
});

// --- promote --------------------------------------------------------------------

async function hiddenRun(h: Harness, extra: Record<string, unknown> = {}): Promise<Run> {
  const res = await launch(h.due(extra), START, h.ctx, { promote: false, consume: true });
  assert.equal(res.outcome, 'running');
  return res.run as Run;
}

test('promote_labels_terminal_keeps_it_names_tab_and_notifies_with_focus', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  h.clock.now = START.plus({ minutes: 2 });

  assert.equal(await promote(run.id, h.ctx), 'promoted');

  const hc = h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] !== 'connect' && c[1] !== 'ls');
  const label = hc[0] as string[];
  assert.equal(label[1], 'label');
  assert.equal(label[2], 't42');
  assert.equal(label[3], 'herdr.space=spTest');
  assert.match(label[4] as string, /^herdr\.tab=tb[0-9a-f]{32}$/);
  assert.deepEqual(hc[1], ['hc', 'keep', 't42']);
  const tab = (label[4] as string).slice('herdr.tab='.length);
  const renames = h.appCalls().filter((c) => c[1] === 'do');
  assert.deepEqual(renames, [
    ['herdr-app', 'do', 'tab.rename', '--id', tab, '--name', '⏰ mirror'],
  ]);

  const after = h.ctx.runs.get(run.id);
  assert.equal(after.promoted_at, '2026-11-14T14:02:00Z');
  assert.equal(after.state, 'running');
  assert.deepEqual(h.notes, [
    {
      title: '⏰ ready',
      message: 'mirror',
      focusArgv: h.ctx.herdr.focusCommand('t42'),
      group: 'mirror',
    },
  ]);

  assert.ok(
    (h.notes[0]?.focusArgv?.[0] ?? '').startsWith('/'),
    'the click runs an absolute herdr-app',
  );

  // Promoting again changes nothing.
  assert.equal(await promote(run.id, h.ctx), 'promoted');
  assert.equal(h.notes.length, 1);
});

test('a herdr-app that cannot be resolved leaves the notification without a click action', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  const ctx = { ...h.ctx, herdr: { ...h.ctx.herdr, appCommand: () => 'cronbot-no-such-app' } };
  assert.equal(await promote(run.id, ctx), 'promoted');
  assert.deepEqual(h.notes, [{ title: '⏰ ready', message: 'mirror', group: 'mirror' }]);
});

test('two promotions of one run at once: one claims it and the other touches nothing', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  // As when a report's promote effect (server) and a tick's retry overlap.
  const outcomes = await Promise.all([promote(run.id, h.ctx), promote(run.id, h.ctx)]);
  assert.deepEqual([...outcomes].sort(), ['deferred', 'promoted']);
  assert.equal(h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label').length, 1);
  assert.equal(h.appCalls().filter((c) => c[2] === 'tab.rename').length, 1);
  assert.deepEqual(titles(h), ['⏰ ready']);
  const after = h.ctx.runs.get(run.id);
  assert.notEqual(after.promoted_at, null);
  assert.equal(after.promote_deferrals, 0, 'the loser does not count a deferral');
});

test('a promotion claim is released on deferral and goes stale if its holder died', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  assert.equal(await promote(run.id, h.ctx), 'deferred');
  delete process.env['STUB_HERDR_MODE'];
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);

  // A claim held by a live promotion blocks; one from a crashed process does not.
  assert.equal(h.ctx.runs.claimPromotion(run.id), true);
  assert.equal(await promote(run.id, h.ctx), 'deferred');
  assert.deepEqual(titles(h), []);
  h.clock.now = START.plus({ minutes: 10 });
  assert.equal(await promote(run.id, h.ctx), 'promoted');
  assert.deepEqual(titles(h), ['⏰ ready']);
});

test('promote_mints_and_names_a_missing_space_once_per_tick', async () => {
  const h = harness();
  const runs: Run[] = [];
  for (const [i, label] of ['first', 'second'].entries()) {
    const job = h.ctx.jobs.create({
      text: label,
      label,
      in: '3d',
      cwd: h.cwd,
      tz: ZONE,
      workspace: 'fresh',
    }).job;
    const run = h.ctx.runs.start(job, job.due, 'claude');
    h.setRun(run.id, { state: 'needs_you', terminal: `t${i + 1}`, tab_label: `⏰ ${label}` });
    runs.push(run);
  }
  h.stubs.setLive([
    { address: 't1', labels: { cronbot: '1' } },
    { address: 't2', labels: { cronbot: '1' } },
  ]);

  const report = await tick(h.ctx);
  assert.deepEqual(
    report.promotions.map((p) => p.outcome),
    ['promoted', 'promoted'],
  );
  const spaces = h.stubs
    .calls()
    .filter((c) => c[0] === 'hc' && c[1] === 'label')
    .map((c) => c[3]);
  assert.equal(spaces.length, 2);
  assert.equal(spaces[0], spaces[1], 'the second promotion joins the minted space');
  assert.match(spaces[0] as string, /^herdr\.space=sp[0-9a-f]{32}$/);
  const spaceRenames = h.appCalls().filter((c) => c[2] === 'space.rename');
  assert.equal(spaceRenames.length, 1);
  assert.equal(argOf(spaceRenames[0] as string[], '--name'), 'fresh');
  assert.equal(h.appCalls().filter((c) => c[2] === 'tab.rename').length, 2);
});

test('promote_with_window_closed_defers_then_degrades_after_30', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  process.env['STUB_HERDR_MODE'] = 'unreachable';

  assert.equal(await promote(run.id, h.ctx), 'deferred');
  assert.equal(h.ctx.runs.get(run.id).promote_deferrals, 1);
  assert.deepEqual(h.notes, []);

  h.setRun(run.id, { promote_deferrals: 29 });
  assert.equal(await promote(run.id, h.ctx), 'degraded');
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'degraded');
  assert.match(after.reason ?? '', /^promotion deferrals exhausted: /);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  const closing = h.stubs
    .calls()
    .filter((c) => c[0] === 'hc' && (c[1] === 'keep' || c[1] === 'kill'));
  assert.deepEqual(closing, [
    ['hc', 'keep', 't42', '--off'],
    ['hc', 'kill', 't42'],
  ]);
});

test('a full space defers the promotion, without limit, until a tab closes', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  applyReport(h.db, h.ctx.clock, run.id, { outcome: 'needs_you' });
  h.clock.now = h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES });
  const full = Array.from({ length: MAX_PROMOTED_PER_SPACE }, (_, i) => ({
    address: `p${i}`,
    labels: { cronbot: '1', 'herdr.space': 'spTest' },
  }));
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }, ...full]);
  assert.equal(await promote(run.id, h.ctx), 'deferred');
  // Well past the closed-window limit: a full space never runs it out.
  for (let i = 0; i < MAX_PROMOTE_DEFERRALS + 5; i++) {
    assert.deepEqual((await tick(h.ctx)).promotions, [{ runId: run.id, outcome: 'deferred' }]);
  }
  const held = h.ctx.runs.get(run.id);
  assert.equal(held.promoted_at, null);
  assert.equal(held.gave_up_at, null);
  assert.equal(held.state, 'needs_you');
  assert.equal(held.promote_deferrals, 1, 'marked once, not counted per tick');
  assert.equal(h.stubs.calls().filter((c) => c[1] === 'label' || c[1] === 'kill').length, 0);
  assert.deepEqual(h.notes, []);
  assert.ok(h.logs.some((l) => l.includes(`${MAX_PROMOTED_PER_SPACE} cronbot tabs already open`)));

  // One tab closes: the next tick shows the run.
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }, ...full.slice(1)]);
  assert.deepEqual((await tick(h.ctx)).promotions, [{ runId: run.id, outcome: 'promoted' }]);
  assert.notEqual(h.ctx.runs.get(run.id).promoted_at, null);
  assert.deepEqual(titles(h), ['⏰ ready']);
});

test('a fire into a full space stays running and is shown by a tick once there is room', async () => {
  const h = harness();
  const job = h.due({ every: '1w' });
  const full = Array.from({ length: MAX_PROMOTED_PER_SPACE }, (_, i) => ({
    address: `p${i}`,
    labels: { cronbot: '1', 'herdr.space': 'spTest' },
  }));
  h.stubs.setLive(full);
  const res = await fire(job.id, h.ctx);
  assert.equal(res.outcome, 'running');
  const run = res.run as Run;
  assert.equal(h.ctx.runs.get(run.id).promote_deferrals, 1, 'marked so a tick retries it');
  assert.deepEqual(h.notes, []);

  h.stubs.setLive([
    { address: run.terminal as string, labels: { cronbot: '1' } },
    ...full.slice(1),
  ]);
  assert.deepEqual((await tick(h.ctx)).promotions, [{ runId: run.id, outcome: 'promoted' }]);
});

test('quiet_close_turns_keep_off_then_kills_after_delay', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  const closing = () => h.stubs.calls().filter((c) => c[1] === 'keep' || c[1] === 'kill');
  const started = Date.now();
  quietClose(run, h.ctx, 150);
  assert.deepEqual(closing(), []);
  await until(() => closing().length === 2);
  assert.ok(Date.now() - started >= 150);
  assert.deepEqual(closing(), [
    ['hc', 'keep', 't42', '--off'],
    ['hc', 'kill', 't42'],
  ]);

  // A terminal that is already gone is logged, never thrown.
  process.env['CRONBOT_HC_BIN'] = join(h.dir, 'no-such-hc');
  quietClose(run, h.ctx, 0);
  await until(() => h.logs.some((l) => l.startsWith('kill t42 failed')));
});

// --- the timeout backstop -------------------------------------------------------------

test('timeout_backstop_promotes_alive_run_as_no_report', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);

  const early = await tick(h.ctx, { now: START.plus({ minutes: 29 }) });
  assert.deepEqual(early.timedOut, []);
  assert.equal(h.ctx.runs.get(run.id).state, 'running');

  h.clock.now = START.plus({ minutes: 31 });
  const report = await tick(h.ctx);
  assert.deepEqual(report.timedOut, [{ runId: run.id, jobId: run.job_id, action: 'promoted' }]);
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'no_report');
  assert.equal(after.reason, 'no report after 30 min');
  assert.notEqual(after.promoted_at, null);
  assert.equal(h.job(run.job_id).status, 'done', 'a one-off is finished');
  assert.deepEqual(titles(h), ['⏰ ready']);
  assert.equal(h.hcRuns().length, 1, 'the finished one-off is not launched again');
});

test('timeout_backstop_degrades_dead_run', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.clock.now = START.plus({ minutes: 31 });
  const report = await tick(h.ctx);
  assert.deepEqual(report.timedOut, [{ runId: run.id, jobId: run.job_id, action: 'degraded' }]);
  assert.equal(h.ctx.runs.get(run.id).state, 'no_report');
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  assert.equal(h.job(run.job_id).status, 'pending', 'a recurring job carries on');
  await tick(h.ctx);
  assert.equal(h.notes.length, 1, 'degraded once');
});

test('a report that lands before the backstop wins', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.setRun(run.id, { state: 'nothing', ended_at: '2026-11-14T14:10:00Z' });
  h.clock.now = START.plus({ minutes: 31 });
  const report = await tick(h.ctx);
  assert.deepEqual(report.timedOut, []);
  assert.equal(h.ctx.runs.get(run.id).state, 'nothing');
});

// --- runs waiting to be shown ------------------------------------------------------------

test('an unpromoted needs-you run whose terminal died is degraded once, then left alone', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  applyReport(h.db, h.ctx.clock, run.id, { outcome: 'needs_you', reason: 'which branch?' });
  h.clock.now = h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES });
  // Window closed: the promotion defers, then herdr-core restarts and the terminal is gone.
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  assert.equal(await promote(run.id, h.ctx), 'deferred');
  delete process.env['STUB_HERDR_MODE'];
  h.stubs.setLive([]);

  const report = await tick(h.ctx);
  assert.deepEqual(report.promotions, [{ runId: run.id, outcome: 'degraded' }]);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'needs_you', 'the outcome stands; only the showing failed');
  assert.notEqual(after.gave_up_at, null);
  assert.ok(h.logs.some((l) => l.includes('which branch?') && l.includes('terminal is gone')));

  const again = await tick(h.ctx);
  assert.deepEqual(again.promotions, []);
  assert.equal(h.notes.length, 1, 'degraded once');
});

test('a no_report run whose terminal died after a deferred promotion is degraded once', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.setRun(run.id, { state: 'no_report', ended_at: '2026-11-14T14:31:00Z', promote_deferrals: 3 });
  await tick(h.ctx);
  await tick(h.ctx);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  assert.notEqual(h.ctx.runs.get(run.id).gave_up_at, null);
});

test('a promotion that gave up is never retried, even when its terminal survived the kill', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  applyReport(h.db, h.ctx.clock, run.id, { outcome: 'needs_you' });
  h.clock.now = h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES });
  process.env['STUB_HC_LABEL_FAIL'] = 'refused';
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const first = await tick(h.ctx);
  assert.deepEqual(first.promotions, [{ runId: run.id, outcome: 'degraded' }]);
  // `hc kill` failed (its errors are swallowed): the terminal is still there.
  delete process.env['STUB_HC_LABEL_FAIL'];
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const second = await tick(h.ctx);
  assert.deepEqual(second.promotions, []);
  assert.equal(h.notes.length, 1, 'never pushed again');
});

test('the backstop degrades a dead run once, and the next tick does not degrade it again', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.clock.now = START.plus({ minutes: 31 });
  await tick(h.ctx);
  await tick(h.ctx);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  assert.notEqual(h.ctx.runs.get(run.id).gave_up_at, null);
});

test('a fire whose promotion deferred is promoted by a later tick, while still running', async () => {
  const h = harness();
  const job = h.ctx.jobs.create({
    text: 'later',
    label: 'later',
    in: '3d',
    cwd: h.cwd,
    tz: ZONE,
  }).job;
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  const res = await fire(job.id, h.ctx);
  assert.match(res.detail, /promote=deferred/);
  delete process.env['STUB_HERDR_MODE'];
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const report = await tick(h.ctx);
  assert.deepEqual(report.promotions, [{ runId: res.run?.id, outcome: 'promoted' }]);
  assert.equal(h.ctx.runs.get(res.run?.id as string).state, 'running');
  assert.deepEqual(titles(h), ['⏰ ready']);
});

// --- tick: selection, caps and finalizing ---------------------------------------------

test('caps: 3 per tick', async () => {
  const h = harness();
  for (let i = 0; i < 5; i++) h.due({ text: `job ${i}`, label: `job-${i}` });
  const report = await tick(h.ctx);
  assert.equal(report.dispatched.length, 3);
  assert.equal(h.hcRuns().length, 3);
  assert.equal(h.ctx.jobs.list().filter((j) => j.claim_pid !== null).length, 0, 'claims released');
});

test('caps: no launches when 6 running', async () => {
  const h = harness();
  for (let i = 0; i < 6; i++) {
    const job = h.ctx.jobs.create({ text: `busy ${i}`, in: '3d', cwd: h.cwd, tz: ZONE }).job;
    h.ctx.runs.start(job, job.due, 'claude');
  }
  h.due();
  const report = await tick(h.ctx);
  assert.deepEqual(report.dispatched, []);
  assert.deepEqual(h.stubs.calls(), [], 'young runs and nothing to launch: Herdr is not asked');
});

test('series_advances_from_original_due_and_six_weeks_overdue_fires_once', async () => {
  const h = harness();
  const job = h.due({ every: '1w' });
  // Six weeks of missed Saturdays at 08:30.
  h.set(job.id, { due: '2026-10-03T08:30:00' });
  await tick(h.ctx);
  assert.equal(h.hcRuns().length, 1);
  assert.equal(h.job(job.id).due, '2026-11-21T08:30:00');

  const run = h.ctx.runs.listForJob(job.id)[0] as Run;
  assert.equal(run.occurrence, '2026-10-03T08:30:00');
  h.setRun(run.id, { state: 'nothing', ended_at: '2026-11-14T14:05:00Z' });
  await tick(h.ctx);
  assert.equal(h.hcRuns().length, 1, 'six weeks overdue fires once');
});

test('until_reached_marks_done', async () => {
  const h = harness();
  const job = h.due({ every: '1d', until: '2026-11-14' });
  await tick(h.ctx);
  assert.equal(h.hcRuns().length, 1);
  assert.equal(h.job(job.id).status, 'done');
});

test('asleep_past_series_due_and_retry_due_fires_once_advances_series_and_clears_retry', async () => {
  const h = harness();
  const job = h.due({ every: '1d' });
  h.set(job.id, { due: '2026-11-11T08:00:00', retry_due: '2026-11-10T15:00:00' });
  const report = await tick(h.ctx);
  assert.equal(report.dispatched.length, 1);
  assert.equal(h.hcRuns().length, 1);
  const after = h.job(job.id);
  assert.equal(after.due, '2026-11-15T08:00:00');
  assert.equal(after.retry_due, null);
  assert.equal(h.ctx.runs.listForJob(job.id)[0]?.occurrence, '2026-11-10T15:00:00');
});

test('oneoff_done_after_degraded_or_skipped_launch_but_pending_while_running', async () => {
  const h = harness();
  const untrusted = mkdtempSync(join(h.dir, 'untrusted-'));
  const running = h.due({ text: 'runs', label: 'runs' });
  const degraded = h.due({ text: 'degrades', label: 'degrades', cwd: untrusted });
  const skipped = h.due({ text: 'skips', label: 'skips' });
  h.stubs.setLive([{ address: 't5', labels: { cronbot: '1', 'cronbot.tab': '⏰ skips' } }]);
  const claude = { projects: { [h.cwd]: { hasTrustDialogAccepted: true } } };
  const report = await withAgentConfigs({ claude }, () => tick(h.ctx));
  assert.deepEqual(Object.fromEntries(report.dispatched.map((d) => [d.jobId, d.outcome])), {
    [running.id]: 'running',
    [degraded.id]: 'degraded',
    [skipped.id]: 'skipped',
  });
  assert.equal(h.job(running.id).status, 'pending');
  assert.equal(h.job(degraded.id).status, 'done');
  assert.equal(h.job(skipped.id).status, 'done');
});

test('dry_run_writes_nothing_and_launches_nothing', async () => {
  const h = harness();
  const job = h.due();
  const old = h.ctx.jobs.create({ text: 'old', label: 'old', in: '3d', cwd: h.cwd, tz: ZONE }).job;
  h.ctx.runs.start(old, old.due, 'claude');
  const snapshot = () => ({
    jobs: h.db.raw.prepare('SELECT * FROM jobs ORDER BY id').all(),
    runs: h.db.raw.prepare('SELECT * FROM runs ORDER BY id').all(),
  });
  const before = snapshot();
  const briefs = existsSync(paths().briefs) ? readdirSync(paths().briefs).length : 0;
  const printed: string[] = [];

  const report = await tick(h.ctx, {
    dryRun: true,
    now: START.plus({ minutes: 45 }),
    print: (l) => printed.push(l),
  });
  assert.equal(report.dryRun, true);
  assert.deepEqual(printed, report.lines);
  assert.ok(printed.some((l) => l.includes(`would time out run`)));
  assert.ok(printed.includes(`  would fire ${job.id}`));
  assert.ok(printed.includes('    hc name    cron-mirror-11140945'));
  assert.deepEqual(snapshot(), before);
  assert.equal(h.hcRuns().length, 0);
  assert.equal(existsSync(paths().briefs) ? readdirSync(paths().briefs).length : 0, briefs);
  assert.deepEqual(h.notes, []);
});

test('a tick that finds the lock held does nothing, silently', async () => {
  const h = harness();
  h.due();
  const release = tryLock(join(testStateDir, 'tick.lock'));
  assert.ok(release);
  try {
    assert.equal(tryLock(join(testStateDir, 'tick.lock')), null);
    const report = await tick(h.ctx);
    assert.equal(report.busy, true);
    assert.deepEqual(h.stubs.calls(), []);
    assert.deepEqual(h.logs, []);
  } finally {
    release();
  }
  assert.equal((await tick(h.ctx)).dispatched.length, 1);
});

// --- fire -----------------------------------------------------------------------

test('manual_fire_promotes_immediately', async () => {
  const h = harness();
  const job = h.ctx.jobs.create({
    text: 'later',
    label: 'later',
    in: '3d',
    cwd: h.cwd,
    tz: ZONE,
  }).job;
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const res = await fire(job.label, h.ctx);
  assert.equal(res.outcome, 'running');
  assert.notEqual(res.run?.promoted_at, null);
  assert.deepEqual(titles(h), ['⏰ ready']);
  assert.deepEqual(h.job(job.id), job);
});

test('fire_quiet_stays_hidden', async () => {
  const h = harness();
  const job = h.due();
  const res = await fire(job.id, h.ctx, { quiet: true });
  assert.equal(res.outcome, 'running');
  assert.equal(res.run?.promoted_at, null);
  assert.deepEqual(h.appCalls(), []);
  assert.deepEqual(h.notes, []);
});

test('fire_without_consume_leaves_job_untouched', async () => {
  const h = harness();
  const oneOff = h.due();
  h.stubs.setLive([{ address: 't3', labels: { cronbot: '1', 'cronbot.tab': '⏰ mirror' } }]);
  const skipped = await fire(oneOff.id, h.ctx);
  assert.equal(skipped.outcome, 'skipped');
  assert.deepEqual(h.job(oneOff.id), oneOff, 'a skip does not finish an unconsumed one-off');

  h.stubs.setLive([]);
  const series = h.due({ text: 'weekly', label: 'weekly', every: '1w' });
  assert.equal((await fire(series.id, h.ctx, { quiet: true })).outcome, 'running');
  assert.deepEqual(h.job(series.id), series);
});

test('fire_without_consume_whose_promotion_gives_up_leaves_the_one_off_untouched', async () => {
  const h = harness();
  const oneOff = h.due();
  process.env['STUB_HC_LABEL_FAIL'] = 'refused';
  const res = await fire(oneOff.id, h.ctx);
  assert.equal(res.outcome, 'degraded');
  assert.equal(res.run?.state, 'degraded');
  assert.match(res.run?.reason ?? '', /label refused/);
  assert.deepEqual(titles(h), ["⏰ mirror: couldn't open a tab"]);
  assert.deepEqual(h.job(oneOff.id), oneOff, 'a full space does not finish an unconsumed one-off');
});

test('a fire without consume: its run outcome never touches the job (report, hook, snooze, timeout)', async () => {
  const h = harness();
  const reports = [
    { outcome: 'needs_you' },
    { outcome: 'if_unreported' },
    { outcome: 'nothing' },
    { outcome: 'snooze', for: '1d' },
  ] as const;
  for (const [i, r] of reports.entries()) {
    for (const every of [undefined, '1w']) {
      const job = h.due({ text: `t${i}${every ?? ''}`, label: `t${i}${every ? 'w' : ''}`, every });
      const res = await fire(job.id, h.ctx, { quiet: true });
      assert.equal(res.outcome, 'running');
      assert.equal(res.run?.consume, false);
      applyReport(h.db, h.ctx.clock, res.run?.id as string, r);
      assert.deepEqual(h.job(job.id), job, `${r.outcome} ${every ?? 'one-off'}`);
    }
  }
});

test('a fire without consume that times out leaves the job as it was', async () => {
  const h = harness();
  const job = h.ctx.jobs.create({
    text: 'later',
    label: 'later',
    in: '3d',
    cwd: h.cwd,
    tz: ZONE,
  }).job;
  const res = await fire(job.id, h.ctx, { quiet: true });
  h.clock.now = START.plus({ minutes: 31 });
  const report = await tick(h.ctx);
  assert.deepEqual(
    report.timedOut.map((t) => [t.runId, t.action]),
    [[res.run?.id, 'degraded']],
  );
  assert.equal(h.ctx.runs.get(res.run?.id as string).state, 'no_report');
  assert.deepEqual(h.job(job.id), job);
});

test('fire with consume claims, finalizes like a tick, and releases', async () => {
  const h = harness();
  const series = h.due({ text: 'weekly', label: 'weekly', every: '1w' });
  const res = await fire(series.id, h.ctx, { quiet: true, consume: true });
  assert.equal(res.outcome, 'running');
  const after = h.job(series.id);
  assert.equal(after.due, '2026-11-21T08:00:00');
  assert.equal(after.claim_pid, null);

  const oneOff = h.due({ text: 'once', label: 'once' });
  h.stubs.setLive([{ address: 't3', labels: { cronbot: '1', 'cronbot.tab': '⏰ once' } }]);
  assert.equal((await fire(oneOff.id, h.ctx, { consume: true })).outcome, 'skipped');
  assert.equal(h.job(oneOff.id).status, 'done');
});

// --- degrade and ctx ------------------------------------------------------------

test('degrade pipes the job to push_command, notifies, and writes the notes file newest first', async () => {
  const pushed = join(testRoot, 'pushed.jsonl');
  const notesFile = join(testRoot, 'notes', 'cronbot.md');
  const h = harness({
    config:
      `push_command = ${JSON.stringify(`cat >> ${pushed}; echo >> ${pushed}`)}\n` +
      `notes_file = ${JSON.stringify(notesFile)}`,
  });
  const job = h.due();
  await degrade(job, null, 'first reason', h.ctx);
  h.clock.now = START.plus({ hours: 1 });
  await degrade(job, null, 'second reason', h.ctx);

  const payloads = readFileSync(pushed, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as unknown);
  assert.deepEqual(payloads[0], {
    job_id: job.id,
    text: job.text,
    cwd: job.cwd,
    reason: 'first reason',
  });
  assert.deepEqual(h.notes[0], {
    title: "⏰ mirror: couldn't open a tab",
    message: 'first reason\nCheck the mirror',
  });

  const stamp = (dt: DateTime) => dt.toLocal().toFormat('yyyy-MM-dd HH:mm');
  const entry = (dt: DateTime, reason: string) =>
    `- **${stamp(dt)}** - Check the mirror\n  - due ${job.due}, ${reason}\n` +
    `  - \`cd ${job.cwd}\` then \`cronbot show ${job.id}\`\n`;
  assert.equal(
    readFileSync(notesFile, 'utf8'),
    '# cronbot\n\nJobs that could not start an agent in Herdr. Newest first.\n\n## Undelivered\n\n' +
      entry(START.plus({ hours: 1 }), 'second reason') +
      '\n' +
      entry(START, 'first reason') +
      '\n',
  );
});

test('a degrade after the agent started carries its resume command everywhere it tells', async () => {
  const pushed = join(testRoot, 'pushed-resume.jsonl');
  const notesFile = join(testRoot, 'notes', 'resume.md');
  const h = harness({
    config:
      `push_command = ${JSON.stringify(`cat >> ${pushed}; echo >> ${pushed}`)}\n` +
      `notes_file = ${JSON.stringify(notesFile)}`,
  });
  // A needs-you agent killed because Herdr refused to show it (R6).
  const run = await hiddenRun(h, { every: '1w' });
  applyReport(h.db, h.ctx.clock, run.id, { outcome: 'needs_you' });
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  process.env['STUB_HC_LABEL_FAIL'] = 'refused';
  assert.equal(await promote(run.id, h.ctx), 'degraded');
  const resume = `cd ${h.cwd} && claude --resume ${run.session_id}`;
  const payload = JSON.parse(readFileSync(pushed, 'utf8').trim()) as { reason: string };
  assert.ok(payload.reason.includes(resume), payload.reason);
  assert.ok(h.notes[0]?.message.includes(resume), h.notes[0]?.message);
  assert.ok(readFileSync(notesFile, 'utf8').includes(`  - resume: \`${resume}\`\n`));

  // Codex learns its session id only from its first notify: point at the runs instead.
  const codexJob = h.due({ text: 'codex', label: 'codexjob', agent: 'codex' });
  const codexRun = h.ctx.runs.start(codexJob, codexJob.due, 'codex');
  h.setRun(codexRun.id, { terminal: 't9' });
  await degrade(codexJob, h.ctx.runs.get(codexRun.id), 'gave up', h.ctx);
  assert.ok(h.notes[1]?.message.includes(`cronbot runs ${codexJob.id}`), h.notes[1]?.message);

  // A run whose agent never started has nothing to resume.
  await degrade(codexJob, null, 'untrusted', h.ctx);
  assert.equal(h.notes[2]?.message, 'untrusted\ncodex');
});

test('a push_command that fails is logged and degrade still notifies', async () => {
  const h = harness({ config: 'push_command = "exit 3"' });
  await degrade(h.due(), null, 'why', h.ctx);
  assert.ok(h.logs.some((l) => l.includes('push_command') && l.includes('exited 3')));
  assert.equal(h.notes.length, 1);
});

test('cronbotBin is the installed shim when present, else this node and CLI entry, quoted', () => {
  const entry = join(testRoot, 'dir with space', 'main.js');
  assert.equal(
    resolveCronbotBin(entry),
    `${JSON.stringify(process.execPath)} ${JSON.stringify(entry)}`,
  );
  const shim = join(paths().binDir, 'cronbot');
  mkdirSync(paths().binDir, { recursive: true });
  writeFileSync(shim, '#!/bin/sh\n');
  try {
    assert.equal(resolveCronbotBin(entry), shim);
  } finally {
    rmSync(shim);
  }
});

test('fire refuses a job awaiting approval and leaves it alone', async () => {
  const h = harness();
  const job = h.due();
  h.set(job.id, { status: 'awaiting_approval' });
  await assert.rejects(fire(job.id, h.ctx, { consume: true }), Forbidden);
  assert.equal(h.hcRuns().length, 0);
  assert.equal(h.job(job.id).claim_pid, null);
});

// --- the report mailbox ---------------------------------------------------------

/** An empty mailbox, so each test sees only its own files. */
function emptyInbox(): string {
  rmSync(paths().inbox, { recursive: true, force: true });
  mkdirSync(paths().inbox, { recursive: true, mode: 0o700 });
  return paths().inbox;
}

const inboxFiles = (): string[] => readdirSync(paths().inbox).sort();

test('dispatch: drainInbox applies a nothing report → run nothing, terminal relabelled #closing, not killed, file deleted', async () => {
  const h = harness();
  emptyInbox();
  const run = await hiddenRun(h);
  const file = queueReport(run.id, { outcome: 'nothing', reason: 'no new mail' });
  assert.deepEqual(inboxFiles(), [file.slice(paths().inbox.length + 1)]);

  const res = await drainInbox(h.ctx);
  assert.deepEqual(res, { applied: 1, ignored: 0, failed: 0 });
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'nothing');
  assert.equal(after.reason, 'no new mail');
  assert.equal(h.job(run.job_id).status, 'done');
  assert.deepEqual(inboxFiles(), []);
  await until(() => h.stubs.calls().some((c) => c[1] === 'label'));
  assert.deepEqual(
    h.stubs.calls().find((c) => c[1] === 'label'),
    ['hc', 'label', 't42', `cronbot.tab=${after.tab_label}#closing`],
  );
  await new Promise((r) => setTimeout(r, 1800));
  assert.ok(!h.stubs.calls().some((c) => c[1] === 'kill'));
  assert.ok(
    h.logs.some((l) => l.includes(run.id) && l.includes('applied')),
    h.logs.join('\n'),
  );
});

test('dispatch: drainInbox with hook_raw for another session → ignored, file deleted', async () => {
  const h = harness();
  emptyInbox();
  const run = await hiddenRun(h, { agent: 'codex' });
  queueReport(run.id, {
    outcome: 'if_unreported',
    hook_raw: JSON.stringify({ type: 'something-else' }),
  });
  assert.deepEqual(await drainInbox(h.ctx), { applied: 0, ignored: 1, failed: 0 });
  assert.equal(h.ctx.runs.get(run.id).state, 'running');
  assert.deepEqual(inboxFiles(), []);
  assert.ok(
    h.logs.some((l) => l.includes(run.id) && l.includes('ignored')),
    h.logs.join('\n'),
  );
});

test('dispatch: invalid file → moved to failed/ with .error.txt, others still processed', async () => {
  const h = harness();
  const inbox = emptyInbox();
  const run = await hiddenRun(h);
  writeFileSync(join(inbox, 'a-1-000000.json'), 'not json');
  writeFileSync(
    join(inbox, 'b-2-000000.json'),
    JSON.stringify({ run: run.id, body: { outcome: 'done' } }),
  );
  writeFileSync(
    join(inbox, 'c-3-000000.json'),
    JSON.stringify({ run: 'zzzzzzzz', body: { outcome: 'nothing' } }),
  );
  queueReport(run.id, { outcome: 'needs_you', summary: 'a question' });
  // Not mail: a write in progress and a dotfile are left alone.
  writeFileSync(join(inbox, '.d-4-000000.json.tmp'), '{');
  writeFileSync(join(inbox, 'e-5-000000.json.tmp'), '{');

  assert.deepEqual(await drainInbox(h.ctx), { applied: 1, ignored: 0, failed: 3 });
  assert.equal(h.ctx.runs.get(run.id).state, 'needs_you');
  assert.deepEqual(inboxFiles(), ['.d-4-000000.json.tmp', 'e-5-000000.json.tmp', 'failed']);
  const failed = readdirSync(join(inbox, 'failed')).sort();
  assert.deepEqual(failed, [
    'a-1-000000.json',
    'a-1-000000.json.error.txt',
    'b-2-000000.json',
    'b-2-000000.json.error.txt',
    'c-3-000000.json',
    'c-3-000000.json.error.txt',
  ]);
  assert.equal(readFileSync(join(inbox, 'failed', 'a-1-000000.json'), 'utf8'), 'not json');
  assert.match(readFileSync(join(inbox, 'failed', 'a-1-000000.json.error.txt'), 'utf8'), /JSON/);
  assert.match(readFileSync(join(inbox, 'failed', 'b-2-000000.json.error.txt'), 'utf8'), /outcome/);
  assert.match(
    readFileSync(join(inbox, 'failed', 'c-3-000000.json.error.txt'), 'utf8'),
    /zzzzzzzz/,
  );
  assert.equal(h.logs.filter((l) => l.includes('failed/')).length, 3, h.logs.join('\n'));

  // Failed mail is never retried.
  assert.deepEqual(await drainInbox(h.ctx), { applied: 0, ignored: 0, failed: 0 });
});

test('dispatch: two concurrent drains apply each file exactly once', async () => {
  const h = harness();
  emptyInbox();
  const runs: Run[] = [];
  for (let i = 0; i < 6; i++) {
    runs.push(await hiddenRun(h, { text: `job ${i}`, label: `job-${i}` }));
  }
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  // needs-you reports, so each drain awaits a promotion and the two interleave.
  for (const run of runs) queueReport(run.id, { outcome: 'needs_you', summary: run.id });

  const [a, b] = await Promise.all([drainInbox(h.ctx), drainInbox(h.ctx)]);
  assert.equal(a.applied + b.applied, runs.length);
  assert.ok(a.applied > 0 && b.applied > 0, 'both drains took part');
  assert.equal(a.failed + b.failed + a.ignored + b.ignored, 0);
  for (const run of runs) assert.equal(h.ctx.runs.get(run.id).state, 'needs_you');
  const applied = h.logs.filter((l) => l.startsWith('mailbox:') && l.includes('applied'));
  assert.equal(applied.length, runs.length, applied.join('\n'));
  assert.deepEqual(inboxFiles(), []);
});

test('dispatch: a claim older than 10 minutes is reclaimed whether or not its drain is alive; a fresh one is not', async () => {
  const h = harness();
  const inbox = emptyInbox();
  const deadRun = await hiddenRun(h, { text: 'dead drain', label: 'dead' });
  const liveRun = await hiddenRun(h, { text: 'live drain', label: 'live' });
  const fresh = await hiddenRun(h, { text: 'fresh', label: 'fresh' });
  const dead = 2 ** 22 + 12345; // above any pid this machine hands out
  for (const [run, pid, age] of [
    [deadRun, dead, INBOX_RECLAIM_MS + 60_000],
    // A live process (this one) that kept a claim too long, e.g. a serve that
    // could not move bad mail aside: still taken over, so it is retried.
    [liveRun, process.pid, INBOX_RECLAIM_MS + 60_000],
    [fresh, dead, 60_000],
  ] as const) {
    const file = queueReport(run.id, { outcome: 'nothing' });
    const claimed = `${file}.processing-${pid}`;
    renameSync(file, claimed);
    const when = new Date(Date.now() - age);
    utimesSync(claimed, when, when);
  }
  assert.deepEqual(await drainInbox(h.ctx), { applied: 2, ignored: 0, failed: 0 });
  assert.equal(h.ctx.runs.get(deadRun.id).state, 'nothing');
  assert.equal(h.ctx.runs.get(liveRun.id).state, 'nothing');
  assert.equal(h.ctx.runs.get(fresh.id).state, 'running');
  assert.equal(inboxFiles().length, 1);
  assert.match(inboxFiles()[0] as string, new RegExp(`^${fresh.id}-.+\\.processing-${dead}$`));
  rmSync(inbox, { recursive: true, force: true });
});

test('dispatch: tick drains the inbox before the timeout backstop (a report mailed 31 min after launch wins over no_report)', async () => {
  const h = harness();
  emptyInbox();
  const run = await hiddenRun(h, { every: '1w' });
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  h.clock.now = START.plus({ minutes: 31 });
  queueReport(run.id, { outcome: 'nothing', reason: 'quiet week' });

  const report = await tick(h.ctx);
  assert.deepEqual(report.timedOut, []);
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.state, 'nothing');
  assert.equal(after.reason, 'quiet week');
  assert.equal(after.promoted_at, null);
  assert.deepEqual(inboxFiles(), []);
  assert.deepEqual(titles(h), []);
});

// --- tab-closed reconciliation ----------------------------------------------------

async function shownRun(h: Harness): Promise<Run> {
  const run = await hiddenRun(h);
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  assert.equal(await promote(run.id, h.ctx), 'promoted');
  return h.ctx.runs.get(run.id);
}

test('a promoted waiting run whose tab is gone gets tab_closed_at', async () => {
  const h = harness();
  const run = await shownRun(h);
  h.stubs.setLive([]);
  h.clock.now = START.plus({ minutes: 5 });
  await tick(h.ctx);
  const after = h.ctx.runs.get(run.id);
  assert.equal(after.tab_closed_at, '2026-11-14T14:05:00Z');
  assert.deepEqual(h.ctx.runs.waiting(), []);
});

test('a live tab is left alone', async () => {
  const h = harness();
  const run = await shownRun(h);
  h.clock.now = START.plus({ minutes: 5 });
  await tick(h.ctx);
  assert.equal(h.ctx.runs.get(run.id).tab_closed_at, null);
});

test('a herdr failure stamps nothing', async () => {
  const h = harness();
  const run = await shownRun(h);
  const down = join(h.dir, 'hc-down');
  writeFileSync(down, '#!/bin/sh\necho "hc: cannot reach the core" >&2\nexit 2\n');
  chmodSync(down, 0o755);
  process.env['CRONBOT_HC_BIN'] = down;
  await tick(h.ctx);
  assert.equal(h.ctx.runs.get(run.id).tab_closed_at, null);
});

test('a needs_you run with no terminal is never stamped', async () => {
  const h = harness();
  const run = await hiddenRun(h);
  h.setRun(run.id, { state: 'needs_you', terminal: null });
  h.stubs.setLive([]);
  await tick(h.ctx);
  assert.equal(h.ctx.runs.get(run.id).tab_closed_at, null);
  assert.equal(h.ctx.runs.waiting().length, 1);
});

// --- close a quiet run's terminal when its turn ends ----------------------------

const killCalls = (h: Harness): string[][] => h.stubs.calls().filter((c) => c[1] === 'kill');

async function quietReported(h: Harness): Promise<Run> {
  const run = await hiddenRun(h);
  h.stubs.setLive([
    { address: 't42', labels: { cronbot: '1', 'cronbot.tab': run.tab_label ?? '' } },
  ]);
  const handled = handleReport(
    h.ctx,
    run.id,
    { outcome: 'nothing', reason: 'quiet' },
    {
      deferEffects: false,
    },
  );
  await handled.runEffects();
  return h.ctx.runs.get(run.id);
}

test('a quiet report relabels the terminal and does not kill it', async () => {
  const h = harness();
  const run = await quietReported(h);
  assert.ok(run.close_after !== null);
  assert.ok(
    h.stubs
      .calls()
      .some(
        (c) =>
          c[1] === 'label' && c[2] === 't42' && c[3] === `cronbot.tab=${run.tab_label}#closing`,
      ),
    JSON.stringify(h.stubs.calls()),
  );
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(killCalls(h).length, 0);
});

const closeAfter = (h: Harness, run: Run): string | null => h.ctx.runs.get(run.id).close_after;

function stopReport(h: Harness, run: Run): Promise<void> {
  return handleReport(
    h.ctx,
    run.id,
    { outcome: 'if_unreported' },
    { deferEffects: false },
  ).runEffects();
}

// --- needs-you hold -------------------------------------------------------------

const labelCalls = (h: Harness): string[][] =>
  h.stubs.calls().filter((c) => c[0] === 'hc' && c[1] === 'label');

test('a needs-you run stays hidden until the agent waits, then the signal shows it', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const reported = handleReport(
    h.ctx,
    run.id,
    { outcome: 'needs_you', summary: 'pick a box' },
    { deferEffects: false },
  );
  await reported.runEffects();
  // The agent is still writing its message: no tab, no notification, and a
  // tick inside the hold leaves it alone.
  h.clock.now = h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES - 1 });
  assert.deepEqual((await tick(h.ctx)).promotions, []);
  assert.equal(labelCalls(h).length, 0);
  assert.deepEqual(h.notes, []);

  await stopReport(h, run);
  const shown = h.ctx.runs.get(run.id);
  assert.notEqual(shown.promoted_at, null);
  assert.equal(shown.promote_after, null);
  assert.equal(shown.state, 'needs_you');
  assert.deepEqual(titles(h), ['⏰ ready']);
  assert.equal(labelCalls(h).length, 1);
});

test('a held needs-you whose agent never signals is shown by the tick once the hold passes', async () => {
  const h = harness();
  const run = await hiddenRun(h, { every: '1w' });
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  applyReport(h.db, h.ctx.clock, run.id, { outcome: 'needs_you' });
  h.clock.now = h.clock.now.plus({ minutes: PROMOTE_HOLD_MINUTES });
  const report = await tick(h.ctx);
  assert.deepEqual(report.promotions, [{ runId: run.id, outcome: 'promoted' }]);
  assert.notEqual(h.ctx.runs.get(run.id).promoted_at, null);
});

test('the Stop report keeps the close pending until the kill is confirmed', async () => {
  const h = harness();
  const run = await quietReported(h);
  await stopReport(h, run);
  // A restart inside the kill delay must still leave the close for a tick.
  assert.equal(closeAfter(h, run), instant(h.clock.now.plus({ milliseconds: CLOSE_RETRY_MS })));
  assert.equal(killCalls(h).length, 0);
  await until(() => killCalls(h).length > 0);
  assert.deepEqual(killCalls(h)[0], ['hc', 'kill', 't42']);
  await until(() => closeAfter(h, run) === null);
});

test('a Stop whose kill fails leaves the close pending, and a later tick closes it', async () => {
  const h = harness();
  const run = await quietReported(h);
  process.env['STUB_HC_KILL_FAIL'] = '1';
  await stopReport(h, run);
  await until(() => h.logs.some((l) => l.includes(`close of run ${run.id} still pending`)));
  assert.notEqual(closeAfter(h, run), null);

  delete process.env['STUB_HC_KILL_FAIL'];
  h.clock.now = h.clock.now.plus({ seconds: 30 });
  await tick(h.ctx);
  assert.equal(killCalls(h).length, 2);
  assert.equal(closeAfter(h, run), null);
});

test('a failed relabel falls back to the 1.5 s close, keeping the close pending until it is confirmed', async () => {
  const h = harness();
  process.env['STUB_HC_LABEL_FAIL'] = '1';
  process.env['STUB_HC_KILL_FAIL'] = '1';
  const run = await hiddenRun(h);
  h.stubs.setLive([{ address: 't42', labels: { cronbot: '1' } }]);
  const handled = handleReport(
    h.ctx,
    run.id,
    { outcome: 'nothing', reason: 'quiet' },
    {
      deferEffects: false,
    },
  );
  await handled.runEffects();
  assert.ok(
    h.logs.some((l) => l.includes('relabel t42 failed')),
    h.logs.join('\n'),
  );
  assert.equal(closeAfter(h, run), instant(h.clock.now.plus({ milliseconds: CLOSE_RETRY_MS })));
  await until(() => h.logs.some((l) => l.includes(`close of run ${run.id} still pending`)));
  assert.notEqual(closeAfter(h, run), null);

  // The kill works the next time: the close is confirmed and cleared.
  delete process.env['STUB_HC_KILL_FAIL'];
  h.clock.now = h.clock.now.plus({ seconds: 30 });
  await tick(h.ctx);
  assert.equal(closeAfter(h, run), null);
});

test('tick closes a terminal whose close_after has passed, and clears it', async () => {
  const h = harness();
  const run = await quietReported(h);
  h.setRun(run.id, { close_after: h.clock.now.minus({ minutes: 1 }).toUTC().toISO() });
  await tick(h.ctx);
  assert.ok(h.stubs.calls().some((c) => c[1] === 'keep' && c[2] === 't42' && c.includes('--off')));
  assert.deepEqual(killCalls(h)[0], ['hc', 'kill', 't42']);
  assert.equal(h.ctx.runs.get(run.id).close_after, null);
});

test('a backstop kill that fails leaves close_after set; the next tick closes it', async () => {
  const h = harness();
  const run = await quietReported(h);
  const due = h.clock.now.minus({ minutes: 1 }).toUTC().toISO();
  h.setRun(run.id, { close_after: due });
  process.env['STUB_HC_KILL_FAIL'] = '1';
  await tick(h.ctx);
  assert.equal(killCalls(h).length, 1);
  assert.equal(closeAfter(h, run), due);

  delete process.env['STUB_HC_KILL_FAIL'];
  await tick(h.ctx);
  assert.equal(killCalls(h).length, 2);
  assert.equal(closeAfter(h, run), null);
});

test('a backstop with herdr down keeps the close for a later tick', async () => {
  const h = harness();
  const run = await quietReported(h);
  h.setRun(run.id, { close_after: h.clock.now.minus({ minutes: 1 }).toUTC().toISO() });
  process.env['CRONBOT_HC_BIN'] = join(h.dir, 'no-such-hc');
  await tick(h.ctx);
  assert.notEqual(closeAfter(h, run), null);
});

test('a failed kill of a terminal that is no longer listed counts as closed', async () => {
  const h = harness();
  const run = await quietReported(h);
  h.setRun(run.id, { close_after: h.clock.now.minus({ minutes: 1 }).toUTC().toISO() });
  h.stubs.setLive([]);
  process.env['STUB_HC_KILL_FAIL'] = '1';
  await tick(h.ctx);
  assert.equal(closeAfter(h, run), null);
});

test('tick leaves a close that is not yet due alone', async () => {
  const h = harness();
  const run = await quietReported(h);
  await tick(h.ctx);
  assert.equal(killCalls(h).length, 0);
  assert.ok(h.ctx.runs.get(run.id).close_after !== null);
});

test('a launch during the closing window is not skipped', async () => {
  const h = harness();
  const job = h.due();
  const label = tabLabelFor(job, START, h.ctx.config);
  h.stubs.setLive([{ address: 't9', labels: { cronbot: '1', 'cronbot.tab': `${label}#closing` } }]);
  const res = await launch(job, START, h.ctx, { promote: false, consume: true });
  assert.notEqual(res.outcome, 'skipped');
});

test('armQuietClose with no terminal only clears the close', async () => {
  const h = harness();
  const run = await quietReported(h);
  h.setRun(run.id, { terminal: null });
  await armQuietClose(h.ctx.runs.get(run.id), h.ctx);
  assert.equal(h.ctx.runs.get(run.id).close_after, null);
});
