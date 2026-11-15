import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { darwinPlatform } from './darwin.js';
import { linuxPlatform } from './linux.js';
import type { Platform, PlatformDeps } from './types.js';

export { findOnPath, setupPath } from './path.js';
export type {
  NotifyOptions,
  Platform,
  PlatformDeps,
  ServiceFile,
  ServiceOptions,
} from './types.js';

const realDeps: PlatformDeps = {
  execFile: (file, args) =>
    new Promise<void>((resolve, reject) => {
      execFile(file, args, { timeout: 20_000 }, (err) => (err ? reject(err) : resolve()));
    }),
  exists: existsSync,
  homeDir: () => homedir(),
  uid: () => process.getuid?.() ?? 0,
};

/** `deps` exists so tests can stub process and filesystem access. */
export function getPlatform(
  os: NodeJS.Platform | string = process.platform,
  deps: Partial<PlatformDeps> = {},
): Platform {
  const d = { ...realDeps, ...deps };
  let platform: Platform;
  switch (os) {
    case 'darwin':
      platform = darwinPlatform(d);
      break;
    case 'linux':
      platform = linuxPlatform(d);
      break;
    default:
      throw new Error(`unsupported platform: ${os}`);
  }
  // CRONBOT_NOTIFY=off silences desktop notifications. The test kit sets it, so
  // a test run (and every CLI it spawns) never pops real notifications.
  if (process.env.CRONBOT_NOTIFY === 'off') return { ...platform, notify: async () => {} };
  return platform;
}
