import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface Paths {
  configDir: string;
  configFile: string;
  stateDir: string;
  db: string;
  token: string;
  log: string;
  briefs: string;
  runsDir: string;
  binDir: string;
  /** The report mailbox: `cronbot report` queues here when the server can't be reached. */
  inbox: string;
  /** Held by the running daemon, so a second one exits. */
  daemonLock: string;
}

/** An env var's value, with the empty string treated as unset. */
function env(name: string): string | undefined {
  return process.env[name] || undefined;
}

/** An XDG base dir. Per the XDG spec, a relative value is ignored. */
function xdgDir(name: string, fallback: string): string {
  const value = env(name);
  return value && isAbsolute(value) ? value : join(homedir(), fallback);
}

/**
 * Every file and directory cronbot uses, all absolute. Computed from the
 * environment on each call, so tests can redirect them at any time.
 *
 * CRONBOT_CONFIG_DIR / CRONBOT_STATE_DIR win; otherwise XDG, otherwise
 * ~/.config/cronbot and ~/.local/state/cronbot.
 */
export function paths(): Paths {
  const configOverride = env('CRONBOT_CONFIG_DIR');
  const stateOverride = env('CRONBOT_STATE_DIR');
  const configDir = configOverride
    ? resolve(configOverride)
    : join(xdgDir('XDG_CONFIG_HOME', '.config'), 'cronbot');
  const stateDir = stateOverride
    ? resolve(stateOverride)
    : join(xdgDir('XDG_STATE_HOME', join('.local', 'state')), 'cronbot');
  return {
    configDir,
    configFile: join(configDir, 'config.toml'),
    stateDir,
    db: join(stateDir, 'cronbot.db'),
    token: join(stateDir, 'serve.token'),
    log: join(stateDir, 'cronbot.log'),
    briefs: join(stateDir, 'briefs'),
    runsDir: join(stateDir, 'runs'),
    binDir: join(stateDir, 'bin'),
    inbox: join(stateDir, 'inbox'),
    daemonLock: join(stateDir, 'daemon.lock'),
  };
}

/**
 * Create cronbot's state dir as mode 0700, and tighten it to 0700 when group
 * or others can enter it. It holds job text, briefs, run summaries and the
 * token, so only its owner may read it, whatever the umask or the mode of
 * the home dir above it. Returns the dir.
 */
export function ensureStateDir(): string {
  const dir = paths().stateDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (statSync(dir).mode & 0o077) chmodSync(dir, 0o700);
  return dir;
}

/** True when `file` is the state dir or inside it. */
export function inStateDir(file: string): boolean {
  const dir = paths().stateDir;
  const abs = resolve(file);
  return abs === dir || abs.startsWith(dir + '/');
}
