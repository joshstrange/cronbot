import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import {
  type AgentName,
  type Config,
  type Db,
  loadConfig,
  openDbReadOnly,
  paths,
} from '@cronbot/core';
import { getAdapter } from '@cronbot/agents';
import {
  agentChecks,
  type Check,
  databaseChecks,
  daemonChecks,
  type DoctorDeps,
  herdrChecks,
  serviceChecks,
  stateDirChecks,
} from '@cronbot/dispatch';
import { herdr } from '@cronbot/herdr';
import { getPlatform, setupPath } from '@cronbot/platform';
import type { Env } from '../env.js';
import { cliEntry, serviceOptions } from '../service-paths.js';
import { shimPath } from './service.js';
import type { Register } from './types.js';

type Level = 'ok' | 'warn' | 'FAIL';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The node path a shim `exec`s, or null when the shim has no such line. */
function shimNode(contents: string): string | null {
  const m = /^exec "((?:\\.|[^"\\])*)"/m.exec(contents);
  return m?.[1] ? m[1].replace(/\\(.)/g, '$1') : null;
}

/** Run one group of shared checks; a group that throws is one FAIL line, not a crash. */
async function group(
  name: string,
  line: Line,
  run: () => Check[] | Promise<Check[]>,
): Promise<void> {
  try {
    for (const c of await run()) line(c.level, c.name, c.detail);
  } catch (e) {
    line('FAIL', name, message(e));
  }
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

      for (const c of stateDirChecks()) line(c.level, c.name, c.detail);

      // Read-only: doctor looks at the store and never creates or migrates it.
      let db: Db | null = null;
      let dbFailed = false;
      try {
        db = openDbReadOnly();
      } catch (e) {
        line('FAIL', 'database', message(e));
        dbFailed = true;
      }
      try {
        const deps: DoctorDeps = {
          config: cfg,
          db,
          agents: (n: AgentName) => getAdapter(n, cfg),
          herdr,
          platform: getPlatform(),
          now: DateTime.now(),
          serviceOptions: serviceOptions(),
        };
        // An unopenable database is already one FAIL line; "no database yet" would contradict it.
        if (!dbFailed) await group('database', line, () => databaseChecks(deps));
        await checkServer(env, cfg, line);
        await group('services installed', line, () => serviceChecks(deps));
        await group('daemon heartbeat', line, () => daemonChecks(deps));
        checkShim(line);
        await group('hc server status', line, () => herdrChecks(deps));
        await group('agent binaries', line, () => agentChecks(deps));
      } finally {
        await db?.destroy().catch(() => {});
      }

      if (failed) process.exitCode = 1;
    });
};

type Line = (level: Level, name: string, detail?: string) => void;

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
