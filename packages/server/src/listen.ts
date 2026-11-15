import { createServer, type Server } from 'node:http';
import { statSync } from 'node:fs';
import { getRequestListener } from '@hono/node-server';
import type { Hono } from 'hono';
import { log as coreLog, paths } from '@cronbot/core';
import { type Ctx, drainInbox, errorText } from '@cronbot/dispatch';
import { createApp } from './app.js';
import { ensureToken } from './auth.js';

/** How often an address that does not exist yet is tried again. */
export const BIND_RETRY_MS = 10_000;
/** How often `serve` drains the report mailbox. */
export const INBOX_DRAIN_MS = 2_000;
const LOOPBACK = '127.0.0.1';

export interface ListenOptions {
  retryMs?: number;
  log?: (message: string) => void;
}

export interface Listening {
  /** The servers bound so far (a waited-for address joins when it binds). */
  servers: Server[];
  /** Stop listening everywhere and stop waiting for missing addresses. */
  close(): Promise<void>;
}

/** Bind hosts as a list: comma-separated, blanks dropped, loopback when empty. Never 0.0.0.0 by default. */
export function parseHosts(value: string | readonly string[] | undefined): string[] {
  const items = value === undefined ? [] : typeof value === 'string' ? [value] : value;
  const hosts = items
    .flatMap((v) => v.split(','))
    .map((h) => h.trim())
    .filter(Boolean);
  return hosts.length > 0 ? hosts : [LOOPBACK];
}

function defaultLog(message: string): void {
  coreLog(message);
  process.stderr.write(`cronbot serve: ${message}\n`);
}

function start(app: Hono, host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(getRequestListener(app.fetch));
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/**
 * Keep trying one address every `retryMs` until it binds. The address missing
 * at login is the optional one (a VPN address not up yet); failing the whole
 * process over it would take loopback down too. Says so once, not per attempt.
 */
export function bindLater(
  app: Hono,
  host: string,
  port: number,
  { retryMs = BIND_RETRY_MS, log = defaultLog }: ListenOptions = {},
): { bound: Promise<Server>; stop(): void } {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let said = false;
  const bound = new Promise<Server>((resolve) => {
    const attempt = (): void => {
      timer = setTimeout(() => {
        if (stopped) return;
        start(app, host, port).then(
          (server) => {
            if (stopped) {
              void closeServer(server);
              return;
            }
            log(`listening on ${host}:${port}`);
            resolve(server);
          },
          (e: Error) => {
            if (!said) {
              log(`still waiting for ${host}:${port} (${e.message})`);
              said = true;
            }
            attempt();
          },
        );
      }, retryMs);
    };
    attempt();
  });
  return {
    bound,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Listen on every host. An address this machine does not have yet
 * (`EADDRNOTAVAIL`) is waited for in the background while the rest serve.
 * Any other bind failure (the port taken, a typo'd host) is a real
 * misconfiguration: everything bound is closed and the promise rejects.
 */
export async function listenAll(
  app: Hono,
  hosts: readonly string[],
  port: number,
  { retryMs = BIND_RETRY_MS, log = defaultLog }: ListenOptions = {},
): Promise<Listening> {
  const servers: Server[] = [];
  const waiting: { stop(): void }[] = [];
  const close = async (): Promise<void> => {
    for (const w of waiting) w.stop();
    await Promise.all(servers.map(closeServer));
  };
  for (const host of hosts) {
    try {
      servers.push(await start(app, host, port));
      log(`listening on ${host}:${port}`);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== 'EADDRNOTAVAIL') {
        await close();
        throw new Error(`cannot bind ${host}:${port} (${err.message})`, { cause: e });
      }
      log(`waiting for ${host}:${port} (${err.message})`);
      const later = bindLater(app, host, port, { retryMs, log });
      waiting.push(later);
      void later.bound.then((server) => servers.push(server));
    }
  }
  return { servers, close };
}

/**
 * Drain the report mailbox now, then every `intervalMs`, one drain at a time.
 * The timer is unref'd: it never keeps a process alive by itself.
 */
export function drainInboxEvery(
  ctx: Ctx,
  intervalMs: number,
  log: (message: string) => void,
): { stop(): void } {
  let busy = false;
  const drain = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      await drainInbox(ctx);
    } catch (e) {
      log(`draining the report mailbox failed: ${errorText(e)}`);
    } finally {
      busy = false;
    }
  };
  void drain();
  const timer = setInterval(() => void drain(), intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

export interface ServeOptions {
  /** How often to drain the report mailbox. Default INBOX_DRAIN_MS. */
  drainMs?: number;
  /** Where serve's own messages go. Default: the log file and stderr. */
  log?: (message: string) => void;
}

/**
 * `cronbot serve`: make sure a token exists, then listen on
 * `config.serve.hosts` : `config.serve.port`, and drain the report mailbox
 * at start and every `drainMs`. Resolves once listening; the servers keep
 * the process alive, and closing them stops the drain too. A fatal bind
 * error exits 1, so a service manager and `cronbot doctor` see it.
 */
export async function serve(ctx: Ctx, opts: ServeOptions = {}): Promise<Listening> {
  const token = ensureToken();
  // As claude-reminders' server did: a hand-edited short token is refused
  // rather than served. ensureToken writes 64 hex chars.
  if (token.length < 32) {
    process.stderr.write(
      `cronbot serve: the token in ${paths().token} is too short; ` +
        'delete the file to have a new one made. Refusing to serve.\n',
    );
    process.exit(1);
  }
  try {
    if (statSync(paths().token).mode & 0o077) {
      process.stderr.write(`cronbot serve: warning: ${paths().token} should be mode 0600\n`);
    }
  } catch {
    // Read a moment ago; a race here is not worth failing over.
  }
  const app = createApp(ctx, token);
  const log =
    opts.log ??
    ((message: string): void => {
      ctx.log(message);
      process.stderr.write(`cronbot serve: ${message}\n`);
    });
  let listening: Listening;
  try {
    listening = await listenAll(app, parseHosts(ctx.config.serve.hosts), ctx.config.serve.port, {
      log,
    });
  } catch (e) {
    process.stderr.write(`cronbot serve: ${(e as Error).message}\n`);
    process.exit(1);
  }
  const drain = drainInboxEvery(ctx, opts.drainMs ?? INBOX_DRAIN_MS, log);
  return {
    servers: listening.servers,
    close: async () => {
      drain.stop();
      await listening.close();
    },
  };
}
