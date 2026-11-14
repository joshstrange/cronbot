import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { DateTime } from 'luxon';
import {
  AGENTS,
  type Config,
  loadConfig,
  openDb,
  paths,
  resolve as resolveDue,
} from '@cronbot/core';
import { getAdapter } from '@cronbot/agents';
import { callJson, herdr } from '@cronbot/herdr';
import { getPlatform, setupPath } from '@cronbot/platform';
import type { Env } from '../env.js';
import { cliEntry, shimPath } from './service.js';
import type { Register } from './types.js';

type Level = 'ok' | 'warn' | 'FAIL';

const STUCK_MINUTES = 30;

function findOnPath(command: string): string | null {
  const candidates = isAbsolute(command)
    ? [command]
    : (process.env['PATH'] ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((d) => join(d, command));
  for (const c of candidates) {
    try {
      accessSync(c, constants.X_OK);
      if (statSync(c).isFile()) return c;
    } catch {
      // not here
    }
  }
  return null;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The node path a shim `exec`s, or null when the shim has no such line. */
function shimNode(contents: string): string | null {
  const m = /^exec "((?:\\.|[^"\\])*)"/m.exec(contents);
  return m?.[1] ? m[1].replace(/\\(.)/g, '$1') : null;
}

export const doctor: Register = (program, env) => {
  program
    .command('doctor')
    .description('check that cronbot is set up and working')
    .action(async () => {
      setupPath();
      let failed = false;
      const line = (level: Level, name: string, detail = ''): void => {
        if (level === 'FAIL') failed = true;
        env.out(`${level.padEnd(4)}  ${name.padEnd(30)} ${detail}\n`.trimEnd() + '\n');
      };

      let config: Config | undefined;
      try {
        config = loadConfig();
        line('ok', 'config', paths().configFile);
      } catch (e) {
        line('FAIL', 'config', message(e));
        config = undefined;
      }
      const cfg = config ?? loadConfig(join(paths().configDir, '.cronbot-no-such-config'));

      checkDb(cfg, line);
      await checkServer(env, cfg, line);
      checkServices(line);
      checkShim(line);
      await checkHerdr(line);
      checkAgents(cfg, line);

      if (failed) process.exitCode = 1;
    });
};

type Line = (level: Level, name: string, detail?: string) => void;

function checkDb(cfg: Config, line: Line): void {
  let db;
  try {
    db = openDb();
  } catch (e) {
    line('FAIL', 'database', message(e));
    return;
  }
  try {
    const rows = db.raw.pragma('integrity_check') as { integrity_check: string }[];
    const verdict = rows.map((r) => r.integrity_check).join('; ');
    line(
      verdict === 'ok' ? 'ok' : 'FAIL',
      'database integrity',
      verdict === 'ok' ? paths().db : verdict,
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
    line(
      'ok',
      'jobs',
      `${jobs.filter((j) => j.status === 'pending').length} pending, ${jobs.length} total`,
    );
    line(
      badTz.length ? 'FAIL' : 'ok',
      'timezones',
      badTz.length ? badTz.join(', ') : `${jobs.length} checked`,
    );

    for (const agent of AGENTS) {
      const adapter = getAdapter(agent, cfg);
      const bad = jobs
        .filter((j) => j.status === 'pending' && (j.agent ?? cfg.default_agent) === agent)
        .filter((j) => !adapter.isTrusted(j.cwd))
        .map((j) => j.label || j.id);
      if (bad.length) {
        line(
          'warn',
          `${agent} trusted cwds`,
          `${bad.length} pending job(s) will hit a trust prompt: ${bad.join(', ')}`,
        );
      } else {
        line('ok', `${agent} trusted cwds`);
      }
    }

    const cutoff = DateTime.utc()
      .minus({ minutes: STUCK_MINUTES })
      .toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'");
    const stuck = db.raw
      .prepare(`select id from runs where state = 'running' and started_at < ?`)
      .all(cutoff) as { id: string }[];
    line(
      stuck.length ? 'warn' : 'ok',
      'stuck runs',
      stuck.length
        ? `${stuck.length} running for over ${STUCK_MINUTES} min: ${stuck.map((r) => r.id).join(', ')}`
        : 'none',
    );
  } finally {
    db.destroy().catch(() => {});
  }
}

async function checkServer(env: Env, cfg: Config, line: Line): Promise<void> {
  const base = `http://127.0.0.1:${cfg.serve.port}`;
  try {
    const health = await env.client().health();
    line(
      health.ok ? 'ok' : 'FAIL',
      'server',
      `${base}${health.pending === undefined ? '' : `, ${health.pending} pending`}`,
    );
  } catch (e) {
    line('FAIL', 'server', `${base}: ${message(e)}`);
  }
}

function checkServices(line: Line): void {
  try {
    const files = getPlatform().serviceFiles({ nodePath: '', cliPath: '', stateDir: '', env: {} });
    const missing = files.filter((f) => !existsSync(f.path));
    line(
      missing.length ? 'FAIL' : 'ok',
      'services installed',
      missing.length
        ? `missing ${missing.map((f) => f.path).join(', ')}; run: cronbot install`
        : files.map((f) => f.path).join(', '),
    );
  } catch (e) {
    line('FAIL', 'services installed', message(e));
  }
}

function checkShim(line: Line): void {
  const shim = shimPath();
  let contents: string;
  try {
    contents = readFileSync(shim, 'utf8');
  } catch {
    line('warn', 'shim', `${shim} missing; run: cronbot install (running as ${cliEntry()})`);
    return;
  }
  const node = shimNode(contents);
  if (!node) {
    line('FAIL', 'shim', `${shim} has no exec line; run: cronbot install`);
  } else if (!existsSync(node)) {
    line('FAIL', 'shim', `node ${node} is gone; run: cronbot install`);
  } else if (node.includes('/.nvm/versions/')) {
    line(
      'warn',
      'shim',
      `node ${node} is under nvm and will break on a node upgrade; re-run cronbot install after upgrading`,
    );
  } else {
    line('ok', 'shim', `${shim} -> ${node}`);
  }
}

async function checkHerdr(line: Line): Promise<void> {
  const hc = process.env['CRONBOT_HC_BIN'] || 'hc';
  try {
    const st = await callJson(hc, ['server', 'status', '--json'], 20_000);
    const version = typeof st['version'] === 'string' ? st['version'] : '?';
    line('ok', 'hc server status', `core ${version}`);
  } catch (e) {
    line('FAIL', 'hc server status', message(e));
  }
  try {
    const spaces = await herdr.spaces();
    line('ok', 'herdr-app', `${spaces.length} space(s)`);
  } catch (e) {
    line('warn', 'herdr-app', `not reachable (due jobs wait for the window): ${message(e)}`);
  }
}

function checkAgents(cfg: Config, line: Line): void {
  for (const agent of AGENTS) {
    const command = cfg.agents[agent].command;
    const found = findOnPath(command);
    if (found) line('ok', `${agent} binary`, found);
    else
      line(
        agent === cfg.default_agent ? 'FAIL' : 'warn',
        `${agent} binary`,
        `"${command}" not found on PATH`,
      );
  }
}
