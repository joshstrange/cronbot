// The report mailbox (`paths().inbox`).
//
// A sandboxed agent (Codex in `ask` / `approve-for-me`) can't connect to the
// server on 127.0.0.1, so `cronbot report` falls back to writing the request
// it would have sent here, one JSON file per report:
// `{ "run": "<runId>", "body": <ReportSchema body> }`. `cronbot serve` and
// `cronbot tick` drain it through `handleReport`, exactly as the HTTP route
// applies a report. Only run reports travel this way, so the series guard
// can't be bypassed through it, and a report acts only on its own run.
//
// Anything able to write the user's state dir can submit run reports. That is
// the same trust as the token file next to it, and the dir is mode 0700.
import { randomBytes } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { paths } from '@cronbot/core';
import { type Report, ReportSchema } from '@cronbot/protocol';
import type { Ctx } from './ctx.js';
import { errorText } from './promote.js';
import { handleReport } from './report.js';

/**
 * A claim this old is taken over by the next drain, whether or not the process
 * that took it is still alive (a drain records a report within moments of
 * claiming it, and keeps the claim only while its effects run). Taking over a
 * claim whose report was already recorded applies it again, which is
 * harmless: a promotion already done or under way is not repeated, and a
 * snooze is only re-timed from the repeat. A quiet report (`nothing`,
 * `snooze`) re-applied while its close is still pending is refused (a run
 * reports once), so that mail moves to failed/; a repeated Stop only kills
 * an already closing terminal again.
 */
export const INBOX_RECLAIM_MS = 10 * 60 * 1000;

/** Where mail that can never be applied goes, each with a `.error.txt` saying why. */
export const INBOX_FAILED_DIR = 'failed';

export interface Mail {
  run: string;
  body: Report;
}

export interface DrainResult {
  applied: number;
  ignored: number;
  failed: number;
}

/** The mailbox dir, created (mode 0700) if missing. */
export function ensureInbox(): string {
  const dir = paths().inbox;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** A run ref as a file-name part: the run is in the body, the name only sorts and tells. */
function nameSafe(runId: string): string {
  return runId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'run';
}

/**
 * Queue a report for `runId` in the mailbox as `<runId>-<epochMs>-<6 hex>.json`.
 * Written to a dotfile first and renamed into place, so a drain never reads a
 * partial file. Returns the file's path.
 */
export function queueReport(runId: string, body: Report, now: number = Date.now()): string {
  const dir = ensureInbox();
  const name = `${nameSafe(runId)}-${now}-${randomBytes(3).toString('hex')}.json`;
  const tmp = join(dir, `.${name}.tmp`);
  const file = join(dir, name);
  const mail: Mail = { run: runId, body };
  writeFileSync(tmp, `${JSON.stringify(mail)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

/** The mail in a file's text, or why there is none. */
export function parseMail(text: string): { mail: Mail } | { error: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { error: `not JSON: ${errorText(e)}` };
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { error: 'not a JSON object' };
  }
  const extra = Object.keys(doc).filter((k) => k !== 'run' && k !== 'body');
  if (extra.length > 0) return { error: `unexpected keys: ${extra.join(', ')}` };
  const { run, body } = doc as { run?: unknown; body?: unknown };
  if (typeof run !== 'string' || run === '') return { error: 'run: expected a run id' };
  const parsed = ReportSchema.safeParse(body);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${['body', ...i.path].join('.')}: ${i.message}`)
      .join('; ');
    return { error: detail };
  }
  return { mail: { run, body: parsed.data } };
}

const MAIL = /\.json$/;
const CLAIM = /^(.+\.json)\.processing-\d+$/;
const STAMP = /-(\d+)-[0-9a-f]{6}\.json$/;

interface Entry {
  /** The mail's own name, `<runId>-<epochMs>-<hex>.json`. */
  name: string;
  /** Its name in the dir now: the same, or a stale claim to take over. */
  current: string;
}

/** Mail waiting in `dir`, plus claims old enough to take over, oldest first. */
function waiting(dir: string, nowMs: number): Entry[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: Entry[] = [];
  for (const current of names) {
    if (current.startsWith('.')) continue;
    if (MAIL.test(current)) {
      found.push({ name: current, current });
      continue;
    }
    const claim = CLAIM.exec(current);
    if (!claim) continue;
    try {
      if (nowMs - statSync(join(dir, current)).mtimeMs < INBOX_RECLAIM_MS) continue;
    } catch {
      continue;
    }
    found.push({ name: claim[1] as string, current });
  }
  const stamp = (name: string): number => Number(STAMP.exec(name)?.[1] ?? Infinity);
  return found.sort(
    (a, b) => stamp(a.name) - stamp(b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

/** Take a file for this process, or null when another drain got there first. */
function claim(dir: string, entry: Entry): string | null {
  const claimed = join(dir, `${entry.name}.processing-${process.pid}`);
  try {
    renameSync(join(dir, entry.current), claimed);
    // A claim's age is from when it was taken, not when the mail was written.
    const now = new Date();
    utimesSync(claimed, now, now);
  } catch {
    return null;
  }
  return claimed;
}

/** Move a claimed file to `failed/`, with a `.error.txt` beside it saying why. */
function fail(dir: string, name: string, claimed: string, reason: string, ctx: Ctx): void {
  const failedDir = join(dir, INBOX_FAILED_DIR);
  try {
    mkdirSync(failedDir, { recursive: true, mode: 0o700 });
    renameSync(claimed, join(failedDir, name));
    writeFileSync(join(failedDir, `${name}.error.txt`), `${reason}\n`, { mode: 0o600 });
    ctx.log(`mailbox: ${name}: moved to ${INBOX_FAILED_DIR}/: ${reason}`);
  } catch (e) {
    // Left claimed: a later drain takes it over and tries again.
    ctx.log(`mailbox: ${name}: ${reason}; and could not move it aside: ${errorText(e)}`);
  }
}

/**
 * Apply every report waiting in the mailbox, oldest first, each through
 * `handleReport` with its effects run before the file is deleted. Mail that
 * is not valid, or whose run doesn't exist, moves to `failed/` with a
 * `.error.txt` and is never retried. Safe to run from several processes at
 * once: each file is claimed by a rename first, and a claim older than
 * `INBOX_RECLAIM_MS` is taken over by the next drain. Never throws.
 *
 * With `deferEffects`, each report's effects start on a later turn of the
 * event loop (as the HTTP route runs them), so the drain returns as soon as
 * every report is recorded.
 */
export async function drainInbox(
  ctx: Ctx,
  { deferEffects = false }: { deferEffects?: boolean } = {},
): Promise<DrainResult> {
  const result: DrainResult = { applied: 0, ignored: 0, failed: 0 };
  const dir = paths().inbox;
  for (const entry of waiting(dir, Date.now())) {
    const { name } = entry;
    const claimed = claim(dir, entry);
    if (claimed === null) continue;

    let parsed: ReturnType<typeof parseMail>;
    try {
      parsed = parseMail(readFileSync(claimed, 'utf8'));
    } catch (e) {
      parsed = { error: `cannot read it: ${errorText(e)}` };
    }
    if ('error' in parsed) {
      fail(dir, name, claimed, parsed.error, ctx);
      result.failed += 1;
      continue;
    }
    const { run: ref, body } = parsed.mail;
    let handled: ReturnType<typeof handleReport>;
    try {
      handled = handleReport(ctx, ref, body, { deferEffects });
    } catch (e) {
      fail(dir, name, claimed, `run ${ref}: ${errorText(e)}`, ctx);
      result.failed += 1;
      continue;
    }
    if (handled.status === 'ignored') {
      ctx.log(`mailbox: ${name}: ignored, its hook payload is not about run ${handled.run.id}`);
      result.ignored += 1;
    } else {
      await handled.runEffects();
      ctx.log(
        `mailbox: ${name}: applied ${body.outcome} to run ${handled.run.id} (now ${handled.run.state})`,
      );
      result.applied += 1;
    }
    try {
      rmSync(claimed, { force: true });
    } catch (e) {
      ctx.log(`mailbox: ${name}: applied, but could not delete it: ${errorText(e)}`);
    }
  }
  return result;
}
