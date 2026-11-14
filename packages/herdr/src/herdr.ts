import { randomBytes } from 'node:crypto';
import { callJson } from './call.js';
import { HerdrError } from './call.js';

export interface Terminal {
  address: string;
  [key: string]: unknown;
}

export interface Space {
  id: string;
  name?: string;
  machine?: unknown;
  tabs?: { id?: string }[];
  [key: string]: unknown;
}

const hcBin = (): string => process.env['CRONBOT_HC_BIN'] || 'hc';
const appBin = (): string => process.env['CRONBOT_HERDR_APP_BIN'] || 'herdr-app';

const hc = (args: string[], timeoutMs = 60000) => callJson(hcBin(), args, timeoutMs);
const app = (args: string[], timeoutMs = 20000) => callJson(appBin(), args, timeoutMs);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function labelArgs(labels: Record<string, string>): string[] {
  return Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
}

/** hc (core) owns the terminals and works with or without a window; herdr-app is the open window. */
export const herdr = {
  async spaces(timeoutMs = 20000): Promise<Space[]> {
    const res = await app(['ls'], timeoutMs);
    return Array.isArray(res['spaces']) ? (res['spaces'] as Space[]) : [];
  },

  /**
   * A space or tab id the window has never seen. Herdr turns an unknown id on
   * a terminal's labels into a new space or tab, so minting one is how a tab
   * appears without `tab.new` (which would take focus).
   */
  mintId(prefix: 'sp' | 'tb'): string {
    return prefix + randomBytes(16).toString('hex');
  },

  /** Match by exact name, ignoring remote-machine spaces; otherwise mint a new id. */
  async spaceId(label: string): Promise<{ id: string; isNew: boolean }> {
    for (const sp of await herdr.spaces()) {
      if (sp.name === label && !sp.machine) return { id: sp.id, isNew: false };
    }
    return { id: herdr.mintId('sp'), isNew: true };
  },

  /** Live terminals carrying every given label. Answers even when the window is closed. */
  async terminals(labels: Record<string, string>): Promise<{ address: string }[]> {
    const res = await hc(['ls', '--json', ...labelArgs(labels)]);
    return Array.isArray(res['terminals']) ? (res['terminals'] as Terminal[]) : [];
  },

  /**
   * On name_taken, retries once as `retryName` (default `<name>-2`); a caller
   * whose names run near hc's 32-char limit passes a retry name that fits.
   */
  async run(args: {
    name: string;
    retryName?: string;
    cwd: string;
    labels: Record<string, string>;
    argv: string[];
    rm: boolean;
  }): Promise<{ address: string; name: string }> {
    const build = (name: string): string[] => [
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--outlive-parent',
      ...(args.rm ? ['--rm'] : []),
      '--name',
      name,
      '--cwd',
      args.cwd,
      ...labelArgs(args.labels),
      '--',
      ...args.argv,
    ];
    let name = args.name;
    let res: Record<string, unknown>;
    try {
      res = await hc(build(name));
    } catch (e) {
      if (!(e instanceof HerdrError) || e.code !== 'name_taken') throw e;
      name = args.retryName ?? `${args.name}-2`;
      res = await hc(build(name));
    }
    const address = res['address'];
    if (typeof address !== 'string' || !address) {
      throw new HerdrError(`no address in hc run response: ${JSON.stringify(res)}`, 'no_address');
    }
    return { address, name };
  },

  async label(addr: string, labels: Record<string, string>): Promise<void> {
    await hc(['label', addr, ...Object.entries(labels).map(([k, v]) => `${k}=${v}`)]);
  },

  async keep(addr: string, on: boolean): Promise<void> {
    await hc(['keep', addr, ...(on ? [] : ['--off'])]);
  },

  async kill(addr: string): Promise<void> {
    await hc(['kill', addr]);
  },

  async alive(addr: string): Promise<boolean> {
    return (await herdr.terminals({})).some((t) => t.address === addr);
  },

  /** The window adopts a labelled terminal a beat after hc starts it; a rename sent before that has nothing to rename. */
  async waitAdopted(tabId: string, attempts = 20, delayMs = 500): Promise<boolean> {
    for (let i = 0; i < attempts; i++) {
      try {
        for (const sp of await herdr.spaces()) {
          if ((sp.tabs ?? []).some((t) => t.id === tabId)) return true;
        }
      } catch (e) {
        if (!(e instanceof HerdrError)) throw e;
      }
      await sleep(delayMs);
    }
    return false;
  },

  async rename(kind: 'tab' | 'space', id: string, name: string): Promise<void> {
    await app(['do', `${kind}.rename`, '--id', id, '--name', name]);
  },

  /** The herdr-app command as configured (`CRONBOT_HERDR_APP_BIN`, else a bare `herdr-app`). */
  appCommand(): string {
    return appBin();
  },

  /**
   * argv that shows this terminal in the Herdr window (for a notification's
   * click action). Pass `app` resolved to an absolute path: the click runs
   * from a shell whose PATH may not have herdr-app on it.
   */
  focusCommand(addr: string, app: string = appBin()): string[] {
    return [app, 'do', 'agent.focus', '--terminal', addr];
  },

  async serverStatus(): Promise<Record<string, unknown>> {
    return hc(['server', 'status']);
  },
};
