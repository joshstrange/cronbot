import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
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
  /**
   * Ask a yes/no question on the terminal; Enter means yes. Null when nobody is
   * there to answer (stdin or stdout is not a terminal).
   */
  confirm(question: string): Promise<boolean | null>;
  /** Process environment. */
  vars: NodeJS.ProcessEnv;
}

async function confirm(question: string): Promise<boolean | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [Y/n] `)).trim().toLowerCase();
    return answer === '' || answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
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
    confirm,
    vars: process.env,
  };
}
