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
