import { spawn } from 'node:child_process';
import QRCode from 'qrcode';
import type { Register } from './types.js';

const WILDCARDS = new Set(['0.0.0.0', '::']);

function isLoopback(host: string): boolean {
  return host.startsWith('127.') || host === '::1' || host === 'localhost';
}

function hostForUrl(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

function openInBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

export const ui: Register = (program, env) => {
  program
    .command('ui')
    .description('print single-use links (and a QR code) to sign in to the web UI')
    .option('--open', "open the loopback link in this computer's browser")
    .option('--revoke-all', 'sign out every browser and mint no link')
    .action(async (opts: { open?: boolean; revokeAll?: boolean }) => {
      const client = env.client();
      if (opts.revokeAll) {
        const n = await client.revokeAllSessions();
        env.out(`revoked ${n} sign-ins\n`);
        return;
      }
      const { code } = await client.createLoginLink();
      const { hosts, port } = env.config().serve;
      const url = (host: string): string =>
        `http://${hostForUrl(host)}:${port}/ui/login?code=${encodeURIComponent(code)}`;

      env.out('Open one of these on the device to sign in (one use, valid 10 minutes):\n');
      for (const host of hosts) {
        env.out(
          WILDCARDS.has(host)
            ? "  (listening on all interfaces: use this computer's address)\n"
            : `  ${url(host)}\n`,
        );
      }
      const qrHost = hosts.find((h) => !WILDCARDS.has(h) && !isLoopback(h));
      if (qrHost !== undefined) {
        env.out(`\n${await QRCode.toString(url(qrHost), { type: 'terminal', small: true })}`);
      }
      if (opts.open) {
        // A wildcard listener also answers on loopback.
        const loopback =
          hosts.find(isLoopback) ?? (hosts.some((h) => WILDCARDS.has(h)) ? '127.0.0.1' : undefined);
        if (loopback === undefined) env.err('cronbot: no loopback host in serve.hosts to open\n');
        else openInBrowser(url(loopback));
      }
    });
};
