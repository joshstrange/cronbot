import { testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { type Config, JobStore, loadConfig, openDb, setDaemonState } from '@cronbot/core';
import { getAdapter } from '@cronbot/agents';
import { herdr } from '@cronbot/herdr';
import type { Platform } from '@cronbot/platform';
import {
  daemonChecks,
  databaseChecks,
  type DoctorDeps,
  runDoctor,
  serviceChecks,
} from '../src/doctor.js';

const NOW = DateTime.fromISO('2026-11-14T14:00:00Z', { setZone: true });

function deps(
  over: Omit<Partial<DoctorDeps>, 'platform'> & { platform?: Partial<Platform> } = {},
): DoctorDeps {
  const dir = mkdtempSync(join(testRoot, 'doctor-'));
  const file = join(dir, 'config.toml');
  writeFileSync(file, '');
  const config: Config = loadConfig(file);
  const { platform: p, ...rest } = over;
  const platform: Platform = {
    serviceFiles: () => [],
    installCommands: () => [],
    uninstallCommands: () => [],
    restartHint: () => '',
    legacyServicePaths: () => [],
    legacyUninstallCommands: () => [],
    serviceLoaded: async () => true,
    notify: async () => {},
    ...p,
  };
  return {
    config,
    db: openDb(join(dir, 'cronbot.db')),
    agents: (n) => getAdapter(n, config),
    herdr,
    platform,
    now: NOW,
    serviceOptions: { nodePath: '', cliPath: '', stateDir: '', env: {} },
    ...rest,
  };
}

const find = <C extends { name: string }>(checks: C[], name: string): C | undefined =>
  checks.find((c) => c.name === name);

test('null db gives the database warn', () => {
  const checks = databaseChecks(deps({ db: null }));
  assert.deepEqual(checks, [
    { name: 'database', level: 'warn', detail: 'no database yet (created on first use)' },
  ]);
});

test('database checks keep the CLI names', () => {
  const names = databaseChecks(deps()).map((c) => c.name);
  assert.deepEqual(names, [
    'database integrity',
    'jobs',
    'timezones',
    'claude trusted cwds',
    'codex trusted cwds',
    'stuck runs',
  ]);
});

test('timezones detail counts jobs, not zones', () => {
  const d = deps();
  const detail = () => find(databaseChecks(d), 'timezones')?.detail;
  assert.equal(detail(), 'No jobs yet');
  const jobs = new JobStore(d.db!, () => NOW, d.config);
  jobs.create({ text: 'one', in: '2d', cwd: testRoot });
  assert.equal(detail(), 'The one job resolves');
  jobs.create({ text: 'two', in: '3d', cwd: testRoot });
  assert.equal(detail(), 'All 2 jobs resolve');
});

test('heartbeat ok at 60 s, FAIL at 180 s, warn when absent', () => {
  const d = deps();
  const db = d.db!;
  assert.equal(find(daemonChecks(d), 'daemon heartbeat')?.level, 'warn');
  assert.match(find(daemonChecks(d), 'daemon heartbeat')?.detail ?? '', /no tick recorded yet/);
  setDaemonState(db, { tick_started_at: NOW.minus({ seconds: 60 }).toUTC().toISO() }, NOW);
  assert.equal(find(daemonChecks(d), 'daemon heartbeat')?.level, 'ok');
  setDaemonState(
    db,
    {
      tick_started_at: NOW.minus({ seconds: 180 }).toUTC().toISO(),
      tick_finished_at: NOW.minus({ seconds: 179 }).toUTC().toISO(),
    },
    NOW,
  );
  const stale = find(daemonChecks(d), 'daemon heartbeat');
  assert.equal(stale?.level, 'FAIL');
  assert.match(stale?.detail ?? '', /last tick started/);
});

test('a tick still running is ok for up to 15 min, then FAIL', () => {
  const d = deps();
  const db = d.db!;
  const at = (seconds: number) => NOW.minus({ seconds }).toUTC().toISO();
  // The last tick finished before this one started: this one is in flight.
  setDaemonState(db, { tick_started_at: at(300), tick_finished_at: at(360) }, NOW);
  let h = find(daemonChecks(d), 'daemon heartbeat');
  assert.equal(h?.level, 'ok');
  assert.equal(h?.detail, 'tick running for 5 min');
  // The first tick ever, not finished yet.
  setDaemonState(db, { tick_started_at: at(45), tick_finished_at: null }, NOW);
  h = find(daemonChecks(d), 'daemon heartbeat');
  assert.equal(h?.level, 'ok');
  assert.equal(h?.detail, 'tick running for 45 s');
  setDaemonState(db, { tick_started_at: at(901), tick_finished_at: at(1000) }, NOW);
  h = find(daemonChecks(d), 'daemon heartbeat');
  assert.equal(h?.level, 'FAIL');
  assert.equal(h?.detail, 'a tick has been running for 15 min');
});

test('an http_error is a FAIL line named http server; none, no line', () => {
  const d = deps();
  assert.equal(find(daemonChecks(d), 'http server'), undefined);
  setDaemonState(
    d.db!,
    { http_error: 'cannot bind 127.0.0.1:7477 (listen EADDRINUSE: address already in use)' },
    NOW,
  );
  assert.deepEqual(find(daemonChecks(d), 'http server'), {
    name: 'http server',
    level: 'FAIL',
    detail: 'cannot bind 127.0.0.1:7477 (listen EADDRINUSE: address already in use)',
  });
});

test('watchdog warns within 24 h', () => {
  const d = deps();
  const db = d.db!;
  assert.equal(find(daemonChecks(d), 'watchdog')?.level, 'ok');
  setDaemonState(
    db,
    {
      watchdog_fired_at: NOW.minus({ hours: 2 }).toUTC().toISO(),
      watchdog_reason: 'tick stalled',
    },
    NOW,
  );
  const w = find(daemonChecks(d), 'watchdog');
  assert.equal(w?.level, 'warn');
  assert.match(w?.detail ?? '', /^fired .*: tick stalled$/);
  setDaemonState(db, { watchdog_fired_at: NOW.minus({ hours: 30 }).toUTC().toISO() }, NOW);
  assert.equal(find(daemonChecks(d), 'watchdog')?.level, 'ok');
});

test('an unparseable watchdog_fired_at warns', () => {
  const d = deps();
  setDaemonState(d.db!, { watchdog_fired_at: 'garbage' }, NOW);
  const w = find(daemonChecks(d), 'watchdog');
  assert.equal(w?.level, 'warn');
  assert.equal(w?.detail, 'watchdog fired at an unreadable time: garbage');
});

test('a future tick_started_at is ok and "just now"', () => {
  const d = deps();
  setDaemonState(d.db!, { tick_started_at: NOW.plus({ seconds: 30 }).toUTC().toISO() }, NOW);
  const h = find(daemonChecks(d), 'daemon heartbeat');
  assert.equal(h?.level, 'ok');
  assert.equal(h?.detail, 'last tick started just now');
});

test('serviceChecks reports daemon loaded false as FAIL', async () => {
  const checks = await serviceChecks(deps({ platform: { serviceLoaded: async () => false } }));
  assert.equal(find(checks, 'daemon loaded')?.level, 'FAIL');
});

test('serviceChecks reports daemon loaded true as ok', async () => {
  const checks = await serviceChecks(deps());
  assert.equal(find(checks, 'daemon loaded')?.level, 'ok');
});

test('legacy services warn', async () => {
  const dir = mkdtempSync(join(testRoot, 'legacy-'));
  const old = join(dir, 'com.cronbot.serve.plist');
  writeFileSync(old, '');
  const checks = await serviceChecks(deps({ platform: { legacyServicePaths: () => [old] } }));
  const c = find(checks, 'old serve/tick services still installed');
  assert.equal(c?.level, 'warn');
  const none = await serviceChecks(deps());
  assert.equal(find(none, 'old serve/tick services still installed'), undefined);
});

test('runDoctor does not close the db', async () => {
  const d = deps();
  await runDoctor(d);
  assert.equal(d.db?.raw.open, true);
});
