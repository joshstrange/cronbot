#!/usr/bin/env node
// Regenerates the README screenshots in docs/images/ from made-up demo data.
//
//   npm run build && npm run build:web
//   node scripts/screenshots.mjs
//
// What it does:
//   1. Builds a throwaway world in a fresh temp dir: a HOME for a made-up
//      developer ("Sam") with four project folders that Claude and Codex
//      trust, a config.toml on a free port, and an empty state dir.
//   2. Starts the daemon from apps/cli/dist with that HOME, config and state,
//      notifications off, and the testkit stubs for hc and herdr-app, so no
//      agent ever starts and no Herdr window is touched.
//   3. Adds the jobs through the API, then writes a few weeks of run history
//      straight into the temp database (plus one Claude conversation file).
//      Every job is due in the future, so nothing runs while it shoots.
//   4. Drives the system Chrome (headless, with a fresh temp profile) over the
//      DevTools Protocol: signs in with a single-use link, then captures each
//      screen at deviceScaleFactor 2 into docs/images/.
//   5. Stops Chrome and the daemon and deletes the temp dir, also on failure.
//
// It never reads or writes your real cronbot state or config, your agent
// settings, or a daemon you are running: everything it touches lives in the
// temp dir, and the daemon it starts listens on a free port of its own.
//
// Environment:
//   CHROME_BIN        Chrome or Chromium to drive (default: the macOS Google Chrome)
//   SHOTS_COLOR       light (default) or dark
//   SHOTS_KEEP_TEMP=1 leave the temp dir in place (its path is printed)

import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { DateTime } from 'luxon';

// Node 24's built-in web APIs; no browser-automation package is needed.
const { AbortSignal, WebSocket, fetch } = globalThis;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = join(ROOT, 'apps/cli/dist/main.js');
const WEB_INDEX = join(ROOT, 'apps/web/dist/spa/index.html');
const OUT = join(ROOT, 'docs/images');
const STUBS = join(ROOT, 'packages/testkit/stubs');
const CHROME =
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const COLOR = process.env.SHOTS_COLOR === 'dark' ? 'dark' : 'light';
/** The demo world's zone, for the daemon and the browser alike. */
const TZ = 'America/New_York';
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.log(`screenshots: ${msg}`);
const hex = (n) => randomBytes(n).toString('hex');

// --- processes and cleanup ---------------------------------------------------

const children = [];
let tmp = null;
let cleaned = false;

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
    }
  }
  if (tmp && process.env.SHOTS_KEEP_TEMP !== '1') {
    // Chrome may still be writing its profile for a moment after SIGTERM.
    for (let i = 0; i < 5; i++) {
      try {
        rmSync(tmp, { recursive: true, force: true });
        break;
      } catch {
        const until = Date.now() + 300;
        while (Date.now() < until) {
          // brief busy wait: cleanup also runs from the synchronous exit handler
        }
      }
    }
  } else if (tmp) {
    log(`kept the temp dir: ${tmp}`);
  }
}

process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });
}

async function waitForChildExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(ms)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

async function until(what, fn, { timeout = 20000, every = 150 } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ''}`);
}

// --- the demo world ----------------------------------------------------------

const PROJECTS = ['web-app', 'billing-service', 'docs-site', 'infra'];

function buildWorld(port) {
  // A short root, so the folder the job page shows reads as a path, not a
  // wall of temp-dir noise. Jobs keep the path as given (not its realpath).
  const root = existsSync('/tmp') ? '/tmp' : realpathSync(tmpdir());
  tmp = mkdtempSync(join(root, 'cronbot-demo-'));
  const home = join(tmp, 'sam');
  const dirs = {
    home,
    config: join(tmp, 'config'),
    state: join(tmp, 'state'),
    chrome: join(tmp, 'chrome-profile'),
    claude: join(home, '.claude'),
    codex: join(home, '.codex'),
    projects: Object.fromEntries(PROJECTS.map((p) => [p, join(home, 'code', p)])),
  };
  for (const d of [dirs.config, dirs.state, dirs.chrome, dirs.claude, dirs.codex]) {
    mkdirSync(d, { recursive: true });
  }
  for (const d of Object.values(dirs.projects)) mkdirSync(d, { recursive: true });

  // Claude Code's trust list: every project folder was opened and trusted.
  const started = Date.now() - 3 * 86400_000;
  const claudeProjects = Object.fromEntries(
    Object.values(dirs.projects).map((p, i) => [
      p,
      { hasTrustDialogAccepted: true, lastStartTime: started - i * 3600_000 },
    ]),
  );
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: claudeProjects }, null, 2));
  // Codex's trust list.
  writeFileSync(
    join(dirs.codex, 'config.toml'),
    Object.values(dirs.projects)
      .map((p) => `[projects."${p}"]\ntrust_level = "trusted"\n`)
      .join('\n'),
  );
  writeFileSync(
    join(dirs.config, 'config.toml'),
    `user_name = "Sam"\n\n[serve]\nport = ${port}\nhosts = ["127.0.0.1"]\n`,
  );
  return dirs;
}

/** A clean environment for the daemon: nothing from the caller's cronbot, agent or XDG setup. */
function daemonEnv(dirs, stubLog, liveFile) {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    TZ,
    HOME: dirs.home,
    CRONBOT_CONFIG_DIR: dirs.config,
    CRONBOT_STATE_DIR: dirs.state,
    CRONBOT_NOTIFY: 'off',
    CRONBOT_HC_BIN: join(STUBS, 'hc'),
    CRONBOT_HERDR_APP_BIN: join(STUBS, 'herdr-app'),
    CLAUDE_CONFIG_DIR: dirs.claude,
    CODEX_HOME: dirs.codex,
    STUB_LOG: stubLog,
    STUB_HC_LIVE_FILE: liveFile,
  };
}

// --- demo data ---------------------------------------------------------------

/** Naive wall clock `YYYY-MM-DDTHH:MM:SS`, as jobs and runs store it. */
const wall = (dt) => dt.toFormat("yyyy-LL-dd'T'HH:mm:ss");
/** UTC instant, as the store writes them. */
const inst = (dt) => dt.toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true });
/** `YYYY-MM-DD HH:MM`, for the API's `at`. */
const at = (dt) => dt.toFormat('yyyy-LL-dd HH:mm');

/** Rounds up to the next quarter hour. */
const quarter = (dt) => {
  const q = dt.set({ second: 0, millisecond: 0 });
  const add = (15 - (q.minute % 15)) % 15 || 15;
  return q.plus({ minutes: add });
};

/**
 * The demo jobs. A recurring job lists its past outcomes oldest first; the
 * series steps back from its next run, one outcome per step. `waiting` marks
 * a run still waiting on Sam.
 */
function demoJobs(now) {
  const N = (reason) => ({ state: 'nothing', reason });
  const Y = (summary, reason, extra = {}) => ({ state: 'needs_you', summary, reason, ...extra });
  const S = (reason, snooze) => ({ state: 'snoozed', reason, snooze });

  const daily = (hh, mm) => {
    let next = now.set({ hour: hh, minute: mm, second: 0, millisecond: 0 });
    if (next < now.plus({ minutes: 20 })) next = next.plus({ days: 1 });
    return next;
  };
  const weekly = (weekday, hh, mm) => {
    let next = now.set({ weekday, hour: hh, minute: mm, second: 0, millisecond: 0 });
    while (next < now.plus({ minutes: 20 })) next = next.plus({ weeks: 1 });
    return next;
  };
  const day = (days, hh, mm) =>
    now.plus({ days }).set({ hour: hh, minute: mm, second: 0, millisecond: 0 });

  return [
    {
      key: 'nightly',
      project: 'web-app',
      label: 'nightly-build',
      text: 'Check whether the nightly build went green after the cache fix',
      context:
        'We changed the dependency cache key in the CI workflow on branch fix-cache. ' +
        'Resolved means three green nightlies in a row. If it fails, say which step and why.',
      every: '1d',
      next: daily(7, 30),
      agent: 'claude',
      history: [
        Y(
          'Nightly failed in the restore-cache step',
          'The cache key still hashes the old lockfile path, so every run misses and the install step times out.',
        ),
        Y(
          'Nightly red again: same cache miss',
          'The fix-cache branch is not merged yet; main still has the old key.',
        ),
        N('Nightly #1182 passed in 14 minutes with a warm cache.'),
        N('Nightly #1183 passed in 13 minutes.'),
        S('The nightly was still running at 07:30. Checking again in an hour.', '1h'),
        N('Nightly #1184 passed in 15 minutes. Two green in a row.'),
        N('Nightly #1185 passed. Three green nightlies in a row; cache hit rate 96%.'),
        Y(
          'Nightly failed: one flaky end-to-end test',
          'checkout.spec.ts timed out waiting for the payment iframe. It passed on retry, so this looks like flake, not the cache.',
        ),
        N('Nightly #1187 passed in 12 minutes.'),
        N('Nightly #1188 passed in 13 minutes.'),
        { state: 'skipped', reason: "The previous run's tab was still open." },
        N('Nightly #1190 passed in 12 minutes.'),
        N('Nightly #1191 passed in 14 minutes.'),
        N('Nightly #1192 passed in 13 minutes.'),
      ],
    },
    {
      key: 'reviews',
      project: 'web-app',
      label: 'pr-482-reviews',
      text: 'Summarise new reviews on PR #482',
      context:
        'PR #482 moves the date picker to the new design system. Summarise new review ' +
        'comments since the last run and flag anything that blocks the merge.',
      every: '1d',
      until: at(day(12, 9, 0)),
      next: daily(9, 0),
      agent: 'claude',
      history: [
        Y(
          '2 new reviews: changes requested on keyboard focus',
          'One reviewer wants the focus ring kept on the day grid; another asked for a test of the month rollover.',
        ),
        N('No new reviews since yesterday.'),
        Y(
          'Approved by one reviewer, one comment left open',
          'The open thread asks whether the old picker can be deleted in this PR or a follow-up.',
        ),
        N('No new reviews since yesterday.'),
        N('Only a CI bot comment (coverage unchanged).'),
        Y(
          '3 new comments, one blocking',
          'A reviewer found that the picker ignores the min date when typing a date by hand. That blocks the merge.',
          { waiting: true, conversation: true },
        ),
      ],
    },
    {
      key: 'backups',
      project: 'infra',
      label: 'backup-check',
      text: "Check the overnight backup logs and confirm last night's snapshot completed",
      every: '1d',
      next: daily(8, 0),
      agent: 'claude',
      history: [
        N('Snapshot finished at 03:12, 41 GB, checksum verified.'),
        N('Snapshot finished at 03:10, 41 GB, checksum verified.'),
        N('Snapshot finished at 03:15, 42 GB, checksum verified.'),
        { state: 'degraded', reason: 'No Herdr window was open, so the run could not be shown.' },
        N('Snapshot finished at 03:11, 42 GB, checksum verified.'),
        { state: 'no_report', reason: null },
        N('Snapshot finished at 03:14, 42 GB, checksum verified.'),
        N('Snapshot finished at 03:09, 42 GB, checksum verified.'),
        N('Snapshot finished at 03:13, 43 GB, checksum verified.'),
      ],
    },
    {
      key: 'audit',
      project: 'billing-service',
      label: 'dependency-audit',
      text: 'Weekly dependency audit: list new high or critical advisories and whether a fix is released',
      every: '1w',
      next: weekly(1, 10, 0),
      agent: 'codex',
      history: [
        N('No new advisories this week.'),
        Y(
          '2 high-severity advisories in transitive dependencies',
          'Both come in through the PDF renderer. Fixed versions are out; a minor bump of the renderer pulls them in.',
        ),
        N("No new advisories. Last week's two are fixed on main."),
        N('One moderate advisory in a dev-only test helper; nothing high or critical.'),
      ],
    },
    {
      key: 'links',
      project: 'docs-site',
      label: 'docs-broken-links',
      text: 'Check the docs site for broken links after the navigation rewrite',
      every: '1w',
      until: at(day(30, 16, 0)),
      next: weekly(4, 16, 0),
      agent: 'claude',
      history: [
        Y(
          '3 broken links in the API reference',
          'The old /reference/v1/ paths are linked from the webhooks guide and the quickstart. Redirects would fix all three.',
        ),
        N('No broken links. The redirects from last week are working.'),
      ],
    },
    {
      key: 'deploy',
      project: 'billing-service',
      label: 'staging-deploy',
      text: 'See if the staging deploy finished and the error rate is back under 0.5%',
      context:
        'The deploy ships the new invoice numbering. Roll back is the on-call runbook, not this job.',
      once: true,
      next: quarter(now.plus({ minutes: 50 })),
      agent: 'claude',
      // One run so far, which snoozed this one-off to its current time.
      past: [
        {
          when: quarter(now.plus({ minutes: 50 })).minus({ hours: 2 }),
          ...S('The deploy is still rolling out (3 of 5 pods). Checking again in 2 hours.', '2h'),
        },
      ],
    },
    {
      key: 'queue',
      project: 'billing-service',
      label: 'invoice-retry-queue',
      text: 'Check that the invoice retry queue drained after the webhook fix',
      once: true,
      done: true,
      agent: 'claude',
      past: [
        {
          when: day(-1, 14, 0),
          ...Y(
            'Retry queue drained, then started growing again',
            'It reached zero overnight, but since 06:40 the webhook handler answers 409 to duplicate events and they are queued for retry.',
            { waiting: true },
          ),
        },
      ],
    },
    {
      key: 'search',
      project: 'docs-site',
      label: 'search-index-rebuild',
      text: "Confirm the docs search index rebuilt after Friday's content migration",
      once: true,
      done: true,
      agent: 'claude',
      past: [
        {
          when: day(-9, 10, 0),
          ...N('The index rebuilt at 22:40 with 1,284 pages; spot checks find the moved pages.'),
        },
      ],
    },
    {
      key: 'flaky',
      project: 'web-app',
      label: 'flaky-test-report',
      text: 'Look at the flaky test report and pick the three worst offenders to fix first',
      once: true,
      next: day(2, 9, 30),
      agent: 'claude',
    },
    {
      key: 'tls',
      project: 'infra',
      label: 'renew-tls-certificate',
      text: 'Renew the TLS certificate reminder: the staging load balancer certificate expires on the 20th',
      once: true,
      next: day(9, 10, 0),
      agent: 'claude',
    },
    {
      key: 'flag',
      project: 'web-app',
      label: 'remove-checkout-flag',
      text: 'Check whether the new-checkout feature flag can be removed (no errors in the last 7 days)',
      once: true,
      next: day(6, 11, 0),
      agent: 'claude',
    },
    {
      key: 'creds',
      project: 'infra',
      label: 'rotate-staging-credentials',
      text: 'Rotate the staging database credentials and confirm every service picked them up',
      every: '4w',
      next: day(13, 14, 0),
      agent: 'codex',
    },
    {
      key: 'release',
      project: 'docs-site',
      label: 'release-notes-draft',
      text: 'Draft the release notes from the merged PRs since the last tag',
      once: true,
      next: day(4, 15, 30),
      agent: 'claude',
    },
  ];
}

/** Steps a wall clock back by an `every` like 1d, 1w or 4w. */
function stepBack(dt, every) {
  const m = /^(\d+)(d|w)$/.exec(every);
  if (!m) throw new Error(`demo data only steps d or w, not ${every}`);
  return m[2] === 'd' ? dt.minus({ days: Number(m[1]) }) : dt.minus({ weeks: Number(m[1]) });
}

// --- HTTP API ------------------------------------------------------------------

function api(base, token) {
  return async (method, path, body) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}

// --- a Claude conversation -------------------------------------------------------

function writeConversation(dirs, cwd, sessionId, start) {
  const t = (s) => start.plus({ seconds: s }).toUTC().toISO();
  const lines = [];
  let n = 0;
  const user = (s, content) =>
    lines.push({
      type: 'user',
      timestamp: t(s),
      isSidechain: false,
      cwd,
      sessionId,
      message: { role: 'user', content },
    });
  const agent = (s, content) =>
    lines.push({
      type: 'assistant',
      timestamp: t(s),
      isSidechain: false,
      cwd,
      sessionId,
      message: { role: 'assistant', content },
    });
  const tool = (s, name, input, output) => {
    const id = `toolu_demo${++n}`;
    agent(s, [{ type: 'tool_use', id, name, input }]);
    user(s + 2, [{ type: 'tool_result', tool_use_id: id, content: output }]);
  };

  user(
    0,
    'Summarise new reviews on PR #482.\n\nPR #482 moves the date picker to the new design system. ' +
      'Summarise new review comments since the last run and flag anything that blocks the merge.\n\n' +
      'The last run was yesterday at 09:00. When you are done, report with `cronbot report`.',
  );
  agent(4, [
    { type: 'text', text: "I'll pull the review comments on PR #482 added since yesterday's run." },
  ]);
  tool(
    6,
    'Bash',
    {
      command: 'gh pr view 482 --json reviews,comments --jq ".reviews[-3:]"',
      description: 'List the latest reviews on PR #482',
    },
    '[\n  {"author":"reviewer-a","state":"CHANGES_REQUESTED","submittedAt":"…"},\n' +
      '  {"author":"reviewer-b","state":"COMMENTED","submittedAt":"…"},\n' +
      '  {"author":"ci-bot","state":"COMMENTED","submittedAt":"…"}\n]',
  );
  tool(
    12,
    'Bash',
    {
      command:
        'gh api repos/{owner}/{repo}/pulls/482/comments --jq ".[-3:][] | .path + \\": \\" + .body"',
      description: 'Read the new inline review comments',
    },
    'src/components/DatePicker.vue: Typing 2026-01-01 by hand skips the min-date check. Blocking for me.\n' +
      'src/components/DatePicker.vue: Nit: the focus ring disappears after the month changes.\n' +
      'src/components/DatePicker.test.ts: Can we cover the min date with a typed value too?',
  );
  tool(
    20,
    'Read',
    { file_path: `${cwd}/src/components/DatePicker.vue` },
    '…\nfunction onInput(value: string) {\n  const parsed = parseDate(value);\n  if (parsed) emit("update:modelValue", parsed);\n}\n…',
  );
  agent(28, [
    {
      type: 'text',
      text:
        'Confirmed: `onInput` emits any date that parses and never checks `min`, so the blocking comment is right. ' +
        'The calendar grid disables earlier days, which is why it only shows up when typing.',
    },
  ]);
  tool(
    32,
    'Bash',
    {
      command: 'cronbot report needs-you --summary "3 new comments, one blocking" --reason "…"',
      description: 'Report that the PR needs Sam',
    },
    'reported: needs-you',
  );
  agent(36, [
    {
      type: 'text',
      text:
        '**3 new comments on PR #482, one of them blocking.**\n\n' +
        '1. **Blocking:** typing a date by hand skips the min-date check (`DatePicker.vue`, `onInput`). ' +
        'The grid disables earlier days, so this only happens with typed input.\n' +
        '2. Nit: the focus ring is lost after changing month.\n' +
        '3. Request for a test that types a date before `min`.\n\n' +
        'Suggested fix: clamp or reject in `onInput` when `parsed < min`, and add the test from comment 3. ' +
        'The PR is otherwise approved.',
    },
  ]);

  const dir = join(dirs.claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${sessionId}.jsonl`),
    lines.map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
}

// --- seeding ---------------------------------------------------------------------

async function seed(call, dirs, now, liveFile) {
  const jobs = demoJobs(now);
  const ids = {};
  for (const j of jobs) {
    const body = {
      text: j.text,
      label: j.label,
      at: at(j.next ?? now.plus({ days: 30 })),
      tz: TZ,
      cwd: dirs.projects[j.project],
      agent: j.agent,
      ...(j.every ? { every: j.every } : {}),
      ...(j.until ? { until: j.until } : {}),
      ...(j.context ? { context: j.context } : {}),
    };
    const res = await call('POST', '/v1/jobs', body);
    ids[j.key] = (res.job ?? res).id;
    if (!ids[j.key])
      throw new Error(`POST /v1/jobs answered without an id: ${JSON.stringify(res)}`);
  }

  const db = new Database(join(dirs.state, 'cronbot.db'), { timeout: 5000 });
  try {
    const cols = new Set(
      db
        .prepare('PRAGMA table_info(runs)')
        .all()
        .map((c) => c.name),
    );
    for (const need of ['acknowledged_at', 'tab_closed_at', 'promote_after']) {
      if (!cols.has(need)) throw new Error(`the database has no runs.${need}; is it migrated?`);
    }
    const insert = db.prepare(`
      INSERT INTO runs (id, job_id, agent, occurrence, started_at, ended_at, state, promoted_at,
        reason, summary, snooze_until, session_id, terminal, agent_name, tab_label, brief_path,
        promote_deferrals, hook_reported, consume, acknowledged_at, tab_closed_at)
      VALUES (@id, @job_id, @agent, @occurrence, @started_at, @ended_at, @state, @promoted_at,
        @reason, @summary, @snooze_until, @session_id, @terminal, @agent_name, @tab_label, NULL,
        0, @hook_reported, 1, @acknowledged_at, @tab_closed_at)`);
    const live = [];
    let conversationRun = null;

    const addRun = (j, when, o) => {
      const id = hex(4);
      const started = when.plus({ seconds: 4 + (parseInt(id.slice(0, 2), 16) % 20) });
      const minutes = 1.5 + (parseInt(id.slice(2, 4), 16) % 40) / 10;
      const ended = started.plus({ seconds: Math.round(minutes * 60) });
      const launched = o.state !== 'skipped' && o.state !== 'degraded';
      const asksYou = o.state === 'needs_you' || o.state === 'no_report';
      const terminal = launched ? `t${hex(2)}` : null;
      const session = launched ? randomUUID() : null;
      const shownUntil = ended.plus({ minutes: 20 + (parseInt(id.slice(4, 6), 16) % 200) });
      insert.run({
        id,
        job_id: ids[j.key],
        agent: j.agent,
        occurrence: wall(when),
        started_at: inst(started),
        ended_at: inst(ended),
        state: o.state,
        promoted_at: asksYou ? inst(ended) : null,
        reason: o.reason ?? null,
        summary: o.summary ?? null,
        snooze_until: o.snooze ? inst(ended.plus({ hours: parseInt(o.snooze, 10) })) : null,
        session_id: session,
        terminal,
        agent_name: launched ? `cronbot-${j.label}-${when.toFormat('LLddHHmm')}` : null,
        tab_label: launched ? `⏰ ${j.label}` : null,
        hook_reported: launched && o.state !== 'no_report' ? 1 : 0,
        acknowledged_at: asksYou && !o.waiting ? inst(shownUntil) : null,
        tab_closed_at: asksYou && !o.waiting ? inst(shownUntil) : null,
      });
      // A waiting run's tab is still open: the stub hc lists its terminal as live.
      if (o.waiting) live.push({ address: terminal, name: null, labels: { cronbot: '1' } });
      if (o.conversation)
        conversationRun = { id, session, cwd: dirs.projects[j.project], start: started };
      return { when, started };
    };

    for (const j of jobs) {
      const runs = [];
      if (j.history) {
        let when = j.next;
        const slots = [];
        for (let i = 0; i < j.history.length; i++) {
          when = stepBack(when, j.every);
          while (when > now.minus({ minutes: 5 })) when = stepBack(when, j.every);
          slots.unshift(when);
        }
        j.history.forEach((o, i) => runs.push(addRun(j, slots[i], o)));
      }
      for (const p of j.past ?? []) runs.push(addRun(j, p.when, p));

      const first = runs.length ? runs.reduce((a, b) => (a.when < b.when ? a : b)).when : now;
      db.prepare('UPDATE jobs SET created_at = ? WHERE id = ?').run(
        inst(first.minus({ hours: 20 })),
        ids[j.key],
      );
      if (j.done) {
        const last = runs.reduce((a, b) => (a.when > b.when ? a : b)).when;
        db.prepare("UPDATE jobs SET status = 'done', due = ? WHERE id = ?").run(
          wall(last),
          ids[j.key],
        );
      }
    }
    writeFileSync(liveFile, JSON.stringify(live));
    if (conversationRun) {
      writeConversation(dirs, conversationRun.cwd, conversationRun.session, conversationRun.start);
    }
    return { ids, conversationRunId: conversationRun?.id ?? null };
  } finally {
    db.close();
  }
}

// --- Chrome over the DevTools Protocol ---------------------------------------------

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.waiters = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(
        typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString(),
      );
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.fail(new Error(`${p.method}: ${msg.error.message}`));
        else p.ok(msg.result);
        return;
      }
      this.waiters = this.waiters.filter((w) => {
        if (w.method !== msg.method) return true;
        w.ok(msg.params);
        return false;
      });
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((ok, fail) => {
      ws.addEventListener('open', ok, { once: true });
      ws.addEventListener('error', () => fail(new Error(`cannot connect to ${url}`)), {
        once: true,
      });
    });
    return new Cdp(ws);
  }

  send(method, params = {}, timeout = 30000) {
    const id = ++this.seq;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`${method}: no answer in ${timeout} ms`));
      }, timeout);
      this.pending.set(id, {
        method,
        ok: (v) => (clearTimeout(timer), ok(v)),
        fail: (e) => (clearTimeout(timer), fail(e)),
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  event(method, timeout = 30000) {
    return new Promise((ok, fail) => {
      const w = { method, ok: (v) => (clearTimeout(timer), ok(v)) };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        fail(new Error(`no ${method} in ${timeout} ms`));
      }, timeout);
      this.waiters.push(w);
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `page script failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
      );
    }
    return res.result.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

async function startChrome(profile) {
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME}; set CHROME_BIN`);
  const port = await freePort();
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--hide-scrollbars',
      `--window-size=${DESKTOP.width},${DESKTOP.height}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--mute-audio',
      '--force-color-profile=srgb',
      '--lang=en-US',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  children.push(chrome);
  const target = await until('Chrome DevTools', async () => {
    if (chrome.exitCode !== null) throw new Error('Chrome exited');
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((t) => t.type === 'page');
  });
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: TZ });
  await cdp.send('Emulation.setLocaleOverride', { locale: 'en-US' });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: COLOR },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  });
  return { chrome, cdp };
}

async function navigate(cdp, url) {
  const loaded = cdp.event('Page.loadEventFired');
  const res = await cdp.send('Page.navigate', { url });
  if (res.errorText) throw new Error(`cannot open ${url}: ${res.errorText}`);
  await loaded;
}

async function setViewport(cdp, { width, height }, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile,
  });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
}

/** Waits until the page shows `text`, nothing is loading, and fonts are in. */
async function settle(cdp, text, what) {
  const probe = `(() => {
    const body = document.body ? document.body.innerText : '';
    if (location.pathname.includes('signed-out') || /Sign in on this device/.test(body)) return 'signed-out';
    const busy = document.querySelector('.q-skeleton, .q-spinner, [aria-busy="true"], .q-loading');
    return !busy && body.includes(${JSON.stringify(text)}) ? 'ok' : '';
  })()`;
  const state = await until(what, () => cdp.eval(probe), { timeout: 20000 });
  if (state === 'signed-out') throw new Error(`${what}: the page asks to sign in`);
  await cdp.eval('document.fonts.ready.then(() => true)');
  await sleep(700);
}

async function shoot(cdp, name) {
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  });
  const file = join(OUT, name);
  writeFileSync(file, Buffer.from(data, 'base64'));
  const kb = Math.round(statSync(file).size / 1024);
  log(`wrote docs/images/${name} (${kb} KB)`);
  if (kb > 400) log(`warning: ${name} is over 400 KB`);
}

/** Types into the field whose label is `label`, as a person would. */
async function typeInto(cdp, label, text) {
  const found = await cdp.eval(`(() => {
    const field = [...document.querySelectorAll('.q-field')].find((f) =>
      (f.querySelector('.q-field__label')?.textContent || '').trim() === ${JSON.stringify(label)});
    const input = field?.querySelector('input, textarea');
    if (!input) return false;
    input.focus();
    return true;
  })()`);
  if (!found) throw new Error(`no field labelled ${label}`);
  await cdp.send('Input.insertText', { text });
}

/** Clicks the button whose text is `text`. */
async function clickButton(cdp, text) {
  const clicked = await cdp.eval(`(() => {
    const b = [...document.querySelectorAll('button, [role="button"]')].find((el) =>
      // Icons are ligature text, so the label is the end of the button's text.
      el.textContent.trim().endsWith(${JSON.stringify(text)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`no button "${text}"`);
}

// --- main ---------------------------------------------------------------------------

async function main() {
  for (const [file, hint] of [
    [MAIN, 'npm run build'],
    [WEB_INDEX, 'npm run build:web'],
  ]) {
    if (!existsSync(file)) throw new Error(`no ${file}; run: ${hint}`);
  }
  mkdirSync(OUT, { recursive: true });

  const port = await freePort();
  const dirs = buildWorld(port);
  log(`temp world in ${tmp}`);
  const stubLog = join(tmp, 'stub-calls.jsonl');
  const liveFile = join(tmp, 'stub-live.json');
  writeFileSync(liveFile, '[]');

  const daemonLog = join(tmp, 'daemon.log');
  writeFileSync(daemonLog, '');
  const { openSync } = await import('node:fs');
  const out = openSync(daemonLog, 'a');
  const daemon = spawn(process.execPath, [MAIN, 'daemon'], {
    cwd: dirs.home,
    env: daemonEnv(dirs, stubLog, liveFile),
    stdio: ['ignore', out, out],
  });
  children.push(daemon);
  const base = `http://127.0.0.1:${port}`;
  try {
    await until('the daemon', async () => {
      if (daemon.exitCode !== null) throw new Error('the daemon exited');
      return (await fetch(`${base}/v1/health`)).ok;
    });
    await until('the first tick', () =>
      /first tick finished|tick failed:/.test(readFileSync(daemonLog, 'utf8')),
    );
  } catch (e) {
    process.stderr.write(readFileSync(daemonLog, 'utf8'));
    throw e;
  }
  log(`daemon up on ${base}`);

  const token = readFileSync(join(dirs.state, 'serve.token'), 'utf8').trim();
  const call = api(base, token);
  const now = DateTime.now().setZone(TZ);
  const { ids, conversationRunId } = await seed(call, dirs, now, liveFile);
  log(`seeded ${Object.keys(ids).length} jobs`);

  const { chrome, cdp } = await startChrome(dirs.chrome);
  try {
    // Sign in the way a person does: open a single-use link, press the button.
    const { code } = await call('POST', '/v1/ui/login-links');
    await setViewport(cdp, DESKTOP, false);
    await navigate(cdp, `${base}/ui/login?code=${encodeURIComponent(code)}`);
    await cdp.eval(
      `(() => { const f = document.querySelector('form'); if (!f) throw new Error('no sign-in form'); f.submit(); return true; })()`,
    );
    await until('sign-in', () =>
      cdp.eval(`location.pathname === '/ui/' && document.readyState === 'complete'`),
    );

    // Wide screens are master-detail: open a job beside each list so no pane is empty.
    await navigate(cdp, `${base}/ui/jobs/${ids.reviews}`);
    await settle(cdp, 'Summarise new reviews on PR #482', 'Upcoming');
    await shoot(cdp, 'upcoming.png');

    await navigate(cdp, `${base}/ui/calendar`);
    await settle(cdp, 'nightly-build', 'Calendar');
    await shoot(cdp, 'calendar.png');

    await navigate(cdp, `${base}/ui/activity/jobs/${ids.queue}`);
    await settle(cdp, 'Check that the invoice retry queue drained', 'Activity');
    await shoot(cdp, 'activity.png');

    // A job opened from the Calendar is a page of its own.
    await navigate(cdp, `${base}/ui/calendar/jobs/${ids.nightly}`);
    await settle(cdp, 'Check whether the nightly build went green', 'the job page');
    await shoot(cdp, 'job.png');

    if (conversationRunId) {
      await navigate(cdp, `${base}/ui/runs/${conversationRunId}/conversation`);
      await settle(cdp, 'one of them blocking', 'the conversation');
      await shoot(cdp, 'conversation.png');
    }

    await setViewport(cdp, PHONE, true);
    await navigate(cdp, `${base}/ui/`);
    await settle(cdp, 'staging-deploy', 'Upcoming on a phone');
    await shoot(cdp, 'phone-upcoming.png');

    await navigate(cdp, `${base}/ui/jobs/new`);
    await settle(cdp, 'What to check', 'the add form');
    await typeInto(cdp, 'Label', 'release-branch');
    await typeInto(
      cdp,
      'What to check',
      'Check whether the Friday release branch is cut and CI is green on it',
    );
    await cdp.eval('document.activeElement && document.activeElement.blur(), true');
    await clickButton(cdp, 'Tomorrow at 9am');
    await until('the next-runs preview', () =>
      cdp.eval(`!document.body.innerText.includes('Pick a first run to save')`),
    );
    await cdp.eval('window.scrollTo(0, 0), true');
    await sleep(500);
    await shoot(cdp, 'phone-add.png');
  } finally {
    cdp.close();
    chrome.kill('SIGTERM');
    await waitForChildExit(chrome, 5000);
    daemon.kill('SIGTERM');
    await waitForChildExit(daemon, 5000);
  }
  log('done');
}

main().then(
  () => {
    cleanup();
    process.exit(0);
  },
  (e) => {
    console.error(`screenshots: ${e.stack ?? e}`);
    cleanup();
    process.exit(1);
  },
);
