import { execFile } from 'node:child_process';
import { basename } from 'node:path';

export class HerdrError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'HerdrError';
    this.code = code;
  }
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

interface Finished {
  stdout: string;
  stderr: string;
  status: number;
}

function run(bin: string, args: string[], timeoutMs: number): Promise<Finished> {
  const name = basename(bin);
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (!err) return resolve({ stdout, stderr, status: 0 });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: string | number };
        if (e.code === 'ENOENT') {
          return reject(new HerdrError(`${name} not on PATH`, 'no_herdr'));
        }
        if (e.killed) {
          return reject(new HerdrError(`${name} timed out: ${args.join(' ')}`, 'timeout'));
        }
        const status = typeof e.code === 'number' ? e.code : 1;
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', status });
      },
    );
  });
}

/**
 * Run one hc / herdr-app command and return its JSON object.
 *
 * Both print JSON, but not in the same place: hc puts errors on stderr as
 * {"error": {"kind", "message", "hint"}} and exits nonzero; herdr-app prints
 * {"error": "<text>"} on stdout and exits 1, and with no window open it prints
 * plain text and exits 2. So both streams are tried (stdout first), and a
 * failure with no JSON at all means nothing is listening.
 */
export async function callJson(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const name = basename(bin);
  const { stdout, stderr, status } = await run(bin, args, timeoutMs);
  const out = stdout.trim();
  const err = stderr.trim();
  const payload = parseJson(out) ?? parseJson(err);
  const cmd = `\`${name} ${args.join(' ')}\``;
  if (payload === undefined || payload === null) {
    const detail = (err || out).slice(0, 200) || 'no output';
    throw new HerdrError(`${cmd}: ${detail}`, status !== 0 ? 'unreachable' : 'unparseable');
  }
  if (typeof payload === 'object' && !Array.isArray(payload)) {
    const obj = payload as Record<string, unknown>;
    const e = obj['error'];
    if (e) {
      if (typeof e === 'object') {
        const eo = e as Record<string, unknown>;
        const kind = eo['kind'] ?? eo['code'];
        const message = eo['message'] ?? eo['kind'] ?? `${name} error`;
        throw new HerdrError(String(message), typeof kind === 'string' && kind ? kind : 'error');
      }
      throw new HerdrError(String(e), 'app_error');
    }
    if (status !== 0) {
      throw new HerdrError(`${cmd} exited ${status}: ${(err || out).slice(0, 200)}`, 'unreachable');
    }
    return obj;
  }
  if (status !== 0) {
    throw new HerdrError(`${cmd} exited ${status}: ${(err || out).slice(0, 200)}`, 'unreachable');
  }
  return {};
}
