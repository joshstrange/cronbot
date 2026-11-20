import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const stubsDir = fileURLToPath(new URL('../stubs/', import.meta.url));

export interface LiveTerminal {
  address: string;
  name?: string;
  labels: Record<string, string>;
}

export interface Stubs {
  /** Every hc / herdr-app call so far, as argv arrays prefixed with the binary name. */
  calls(): string[][];
  /** Replace the live terminals `hc ls` reports. */
  setLive(list: LiveTerminal[]): void;
}

/** Point the herdr binaries at the node stubs and reset their log and live list. */
export function useStubs(): Stubs {
  const dir = mkdtempSync(join(tmpdir(), 'cronbot-stubs-'));
  const log = join(dir, 'calls.jsonl');
  const live = join(dir, 'live.json');
  const hc = join(stubsDir, 'hc');
  const app = join(stubsDir, 'herdr-app');
  for (const f of [hc, app]) chmodSync(f, 0o755);
  writeFileSync(log, '');
  writeFileSync(live, '[]');
  process.env['CRONBOT_HC_BIN'] = hc;
  process.env['CRONBOT_HERDR_APP_BIN'] = app;
  process.env['STUB_LOG'] = log;
  process.env['STUB_HC_LIVE_FILE'] = live;
  delete process.env['STUB_HC_LIVE'];
  delete process.env['STUB_HC_NAME_TAKEN'];
  delete process.env['STUB_HC_RUN_GARBLED'];
  delete process.env['STUB_HC_LABEL_FAIL'];
  delete process.env['STUB_HC_KILL_FAIL'];
  delete process.env['STUB_HERDR_MODE'];
  return {
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as string[])
        : [],
    setLive: (list) => writeFileSync(live, JSON.stringify(list)),
  };
}

/**
 * Stand in for the service manager. Doctor asks `launchctl`/`systemctl`
 * whether the daemon is loaded; these exit 0 from `<home>/bin`, which every
 * CLI puts on its PATH, so no test asks the real one.
 */
export function useServiceStubs(home: string): void {
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['launchctl', 'systemctl']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, name), 0o755);
  }
}
