import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { CronbotClient } from '@cronbot/client';
import { type Config, loadConfig, paths } from '@cronbot/core';

/** Everything a command touches outside its own arguments, so each one is testable and replaceable. */
export interface Env {
  /** An API client for the configured server. `runId` defaults to `$CRONBOT_RUN`. */
  client(runId?: string): CronbotClient;
  config(): Config;
  out(text: string): void;
  err(text: string): void;
  now(): DateTime;
  /** Everything on stdin, or '' when there is none. */
  stdin(): Promise<string>;
  /** Process environment. */
  vars: NodeJS.ProcessEnv;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  } catch {
    return '';
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readToken(): string {
  try {
    return readFileSync(paths().token, 'utf8').trim();
  } catch {
    return '';
  }
}

export function realEnv(): Env {
  let config: Config | undefined;
  const loadOnce = (): Config => (config ??= loadConfig());
  return {
    client: (runId) =>
      new CronbotClient({
        baseUrl: `http://127.0.0.1:${loadOnce().serve.port}`,
        token: readToken(),
        runId: runId || process.env['CRONBOT_RUN'] || undefined,
      }),
    config: loadOnce,
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    now: () => DateTime.now(),
    stdin: readStdin,
    vars: process.env,
  };
}
