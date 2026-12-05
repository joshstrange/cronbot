import { existsSync, statSync } from 'node:fs';
import { DateTime } from 'luxon';
import {
  AGENTS,
  type AgentName,
  type Config,
  type Db,
  getDaemonState,
  paths,
  resolve as resolveDue,
} from '@cronbot/core';
import type { AgentAdapter } from '@cronbot/agents';
import { callJson } from '@cronbot/herdr';
import { findOnPath, type Platform, type ServiceOptions } from '@cronbot/platform';
import type { Herdr } from './ctx.js';

export type CheckLevel = 'ok' | 'warn' | 'FAIL';

export interface Check {
  name: string;
  level: CheckLevel;
  detail: string;
}

/** The daemon's tick heartbeat is stale after this long. */
export const HEARTBEAT_STALE_SECONDS = 120;
/** A tick still running after this long is stuck (the watchdog's long-tick limit). */
export const TICK_RUNNING_LIMIT_SECONDS = 900;
/** A watchdog firing is worth a warning for this long. */
export const WATCHDOG_RECENT_HOURS = 24;

const STUCK_MINUTES = 30;

export interface DoctorDeps {
  config: Config;
  /** The open database, or null when none exists yet. Doctor never closes it. */
  db: Db | null;
  agents: (n: AgentName) => AgentAdapter;
  herdr: Herdr;
  platform: Platform;
  now: DateTime;
  serviceOptions: ServiceOptions;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const check = (name: string, level: CheckLevel, detail = ''): Check => ({ name, level, detail });

/** `3 minutes ago`, measured from `now`; the raw text when it does not parse. */
function relative(iso: string, now: DateTime): string {
  const at = DateTime.fromISO(iso, { setZone: true });
  return at.isValid ? (at.toRelative({ base: now }) ?? iso) : iso;
}

/** cronbot's state dir must be private to its owner (it holds job text and run summaries). */
export function stateDirChecks(): Check[] {
  const dir = paths().stateDir;
  let mode: number;
  try {
    mode = statSync(dir).mode & 0o777;
  } catch {
    return [check('state dir', 'warn', `${dir} does not exist yet (created on first use)`)];
  }
  if (mode & 0o077) {
    const octal = mode.toString(8).padStart(3, '0');
    return [
      check(
        'state dir',
        'warn',
        `${dir} is mode ${octal}, so other users can read it; run: chmod 700 ${dir}`,
      ),
    ];
  }
  return [check('state dir', 'ok', dir)];
}

export function databaseChecks(d: DoctorDeps): Check[] {
  const { db, config: cfg } = d;
  if (db === null) return [check('database', 'warn', 'no database yet (created on first use)')];
  const out: Check[] = [];
  const rows = db.raw.pragma('integrity_check') as { integrity_check: string }[];
  const verdict = rows.map((r) => r.integrity_check).join('; ');
  out.push(
    check(
      'database integrity',
      verdict === 'ok' ? 'ok' : 'FAIL',
      verdict === 'ok' ? paths().db : verdict,
    ),
  );

  const jobs = db.raw.prepare(`select * from jobs where deleted_at is null`).all() as {
    id: string;
    label: string;
    due: string;
    retry_due: string | null;
    tz: string;
    cwd: string;
    agent: string | null;
    status: string;
  }[];

  // An unresolvable zone makes every tick throw; it is the worst failure there is.
  const badTz: string[] = [];
  for (const j of jobs) {
    for (const due of [j.due, j.retry_due]) {
      if (due === null) continue;
      try {
        if (!resolveDue(due, j.tz).isValid) throw new Error('invalid');
      } catch {
        badTz.push(`${j.label || j.id} (${j.tz})`);
        break;
      }
    }
  }
  out.push(
    check(
      'jobs',
      'ok',
      `${jobs.filter((j) => j.status === 'pending').length} pending, ${jobs.length} total`,
    ),
  );
  out.push(
    check(
      'timezones',
      badTz.length ? 'FAIL' : 'ok',
      badTz.length
        ? badTz.join(', ')
        : jobs.length === 0
          ? 'No jobs yet'
          : jobs.length === 1
            ? 'The one job resolves'
            : `All ${jobs.length} jobs resolve`,
    ),
  );

  for (const agent of AGENTS) {
    const adapter = d.agents(agent);
    const bad = jobs
      .filter((j) => j.status === 'pending' && (j.agent ?? cfg.default_agent) === agent)
      .filter((j) => !adapter.isTrusted(j.cwd))
      .map((j) => j.label || j.id);
    if (bad.length) {
      out.push(
        check(
          `${agent} trusted cwds`,
          'warn',
          `${bad.length} pending job(s) will hit a trust prompt: ${bad.join(', ')}`,
        ),
      );
    } else {
      out.push(check(`${agent} trusted cwds`, 'ok'));
    }
  }

  const cutoff = d.now
    .toUTC()
    .minus({ minutes: STUCK_MINUTES })
    .toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'");
  const stuck = db.raw
    .prepare(`select id from runs where state = 'running' and started_at < ?`)
    .all(cutoff) as { id: string }[];
  out.push(
    check(
      'stuck runs',
      stuck.length ? 'warn' : 'ok',
      stuck.length
        ? `${stuck.length} running for over ${STUCK_MINUTES} min: ${stuck.map((r) => r.id).join(', ')}`
        : 'none',
    ),
  );
  return out;
}

/** `45 s` under a minute, else whole minutes: `5 min`. */
function duration(seconds: number): string {
  return seconds < 60 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min`;
}

/**
 * The daemon's own record of itself: its tick heartbeat, any watchdog firing,
 * and an HTTP server that could not bind.
 */
export function daemonChecks(d: DoctorDeps): Check[] {
  if (d.db === null) return [];
  const state = getDaemonState(d.db);
  const out: Check[] = [];

  const started = state.tick_started_at;
  const startedAt = started === undefined ? null : DateTime.fromISO(started, { setZone: true });
  if (started === undefined || startedAt === null || !startedAt.isValid) {
    out.push(check('daemon heartbeat', 'warn', 'no tick recorded yet'));
  } else {
    const age = d.now.diff(startedAt, 'seconds').seconds;
    const finished = state.tick_finished_at;
    const finishedAt =
      finished === undefined ? null : DateTime.fromISO(finished, { setZone: true });
    // No end recorded since this tick started: it is still running, and a
    // long tick is not a stale heartbeat until it outruns the watchdog's limit.
    const inFlight = finishedAt === null || !finishedAt.isValid || finishedAt < startedAt;
    if (age <= 0) {
      // A tick stamped slightly ahead of this clock is "just now", never a negative age.
      out.push(check('daemon heartbeat', 'ok', 'last tick started just now'));
    } else if (inFlight) {
      out.push(
        age <= TICK_RUNNING_LIMIT_SECONDS
          ? check('daemon heartbeat', 'ok', `tick running for ${duration(age)}`)
          : check('daemon heartbeat', 'FAIL', `a tick has been running for ${duration(age)}`),
      );
    } else {
      const when = relative(started, d.now);
      out.push(
        age <= HEARTBEAT_STALE_SECONDS
          ? check('daemon heartbeat', 'ok', `last tick started ${when}`)
          : check('daemon heartbeat', 'FAIL', `last tick started ${when}`),
      );
    }
  }

  if (state.http_error !== undefined) {
    out.push(check('http server', 'FAIL', state.http_error));
  }

  const fired = state.watchdog_fired_at;
  const firedAt = fired === undefined ? null : DateTime.fromISO(fired, { setZone: true });
  if (fired !== undefined && firedAt !== null && !firedAt.isValid) {
    out.push(check('watchdog', 'warn', `watchdog fired at an unreadable time: ${fired}`));
  } else if (
    fired !== undefined &&
    firedAt !== null &&
    d.now.diff(firedAt, 'hours').hours < WATCHDOG_RECENT_HOURS
  ) {
    out.push(
      check(
        'watchdog',
        'warn',
        `fired ${relative(fired, d.now)}: ${state.watchdog_reason ?? 'unknown reason'}`,
      ),
    );
  } else {
    out.push(check('watchdog', 'ok', `not fired in ${WATCHDOG_RECENT_HOURS} h`));
  }
  return out;
}

export async function serviceChecks(d: DoctorDeps): Promise<Check[]> {
  const out: Check[] = [];
  try {
    const files = d.platform.serviceFiles(d.serviceOptions);
    const missing = files.filter((f) => !existsSync(f.path));
    out.push(
      check(
        'services installed',
        missing.length ? 'FAIL' : 'ok',
        missing.length
          ? `missing ${missing.map((f) => f.path).join(', ')}; run: cronbot install`
          : files.map((f) => f.path).join(', '),
      ),
    );
  } catch (e) {
    out.push(check('services installed', 'FAIL', message(e)));
  }
  try {
    const loaded = await d.platform.serviceLoaded();
    out.push(
      check(
        'daemon loaded',
        loaded ? 'ok' : 'FAIL',
        loaded ? '' : 'the daemon service is not running; run: cronbot install',
      ),
    );
  } catch (e) {
    out.push(check('daemon loaded', 'FAIL', message(e)));
  }
  return out;
}

export async function herdrChecks(d: DoctorDeps): Promise<Check[]> {
  const out: Check[] = [];
  const hc = process.env['CRONBOT_HC_BIN'] || 'hc';
  try {
    const st = await callJson(hc, ['server', 'status', '--json'], 20_000);
    const version = typeof st['version'] === 'string' ? st['version'] : '?';
    out.push(check('hc server status', 'ok', `core ${version}`));
  } catch (e) {
    out.push(check('hc server status', 'FAIL', message(e)));
  }
  try {
    const spaces = await d.herdr.spaces();
    out.push(check('herdr-app', 'ok', `${spaces.length} space(s)`));
  } catch (e) {
    out.push(
      check('herdr-app', 'warn', `not reachable (due jobs wait for the window): ${message(e)}`),
    );
  }
  return out;
}

export function agentChecks(d: DoctorDeps): Check[] {
  return AGENTS.map((agent) => {
    // The very resolution the dispatcher does before handing argv to hc.
    const command = d.config.agents[agent].command;
    const found = findOnPath(command);
    if (found) return check(`${agent} binary`, 'ok', found);
    return check(
      `${agent} binary`,
      agent === d.config.default_agent ? 'FAIL' : 'warn',
      `"${command}" not found on PATH`,
    );
  });
}

/** Every check, in order. The caller owns `d.db`; this never closes it. */
export async function runDoctor(d: DoctorDeps): Promise<Check[]> {
  return [
    ...stateDirChecks(),
    ...databaseChecks(d),
    ...(await serviceChecks(d)),
    ...daemonChecks(d),
    ...(await herdrChecks(d)),
    ...agentChecks(d),
  ];
}
