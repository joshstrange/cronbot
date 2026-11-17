import { testHome, testRoot } from '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DateTime } from 'luxon';
import { loadConfig, openDb, SessionStore } from '@cronbot/core';
import { makeCtx } from '@cronbot/dispatch';
import { UI_HEADER } from '@cronbot/protocol';
import { useStubs } from '@cronbot/testkit';
import { createApp } from '../src/app.js';
import { SESSION_COOKIE } from '../src/auth.js';

const TOKEN = 't'.repeat(64);
const START = DateTime.fromISO('2026-11-14T09:00:00', { zone: 'America/New_York' });
const URL_ = 'http://127.0.0.1:7477/mcp';

let count = 0;
function harness() {
  count += 1;
  useStubs();
  const dir = mkdtempSync(join(testRoot, `mcp-${count}-`));
  const toml = join(dir, 'config.toml');
  writeFileSync(toml, '');
  const ctx = makeCtx({
    config: loadConfig(toml),
    db: openDb(join(dir, 'cronbot.db')),
    clock: () => START,
    platform: {
      serviceFiles: () => [],
      installCommands: () => [],
      uninstallCommands: () => [],
      restartHint: () => '',
      legacyServicePaths: () => [],
      legacyUninstallCommands: () => [],
      serviceLoaded: async () => true,
      notify: async () => {},
    },
    cronbotBin: '"/opt/test/node" "/opt/test/main.js"',
    log: () => {},
  });
  const cwd = mkdtempSync(join(testHome, 'cwd-'));
  writeFileSync(
    join(testHome, '.claude.json'),
    JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } } }),
  );
  return { ctx, app: createApp(ctx, TOKEN, { version: '1.2.3' }), cwd };
}

const HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  Authorization: `Bearer ${TOKEN}`,
};

function rpc(method: string, params?: unknown, id = 1) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) });
}

interface Rpc {
  result?: {
    serverInfo: { name: string; version: string };
    instructions: string;
    tools: { name: string }[];
    isError: boolean;
    content: unknown[];
  };
  error?: unknown;
}
async function post(
  h: ReturnType<typeof harness>,
  body: string,
  headers: Record<string, string> = HEADERS,
): Promise<{ res: Response; json: Rpc }> {
  const res = await h.app.fetch(new Request(URL_, { method: 'POST', headers, body }));
  const text = await res.text();
  return { res, json: text ? (JSON.parse(text) as Rpc) : {} };
}

test('initialize returns serverInfo cronbot', async () => {
  const h = harness();
  const { res, json } = await post(
    h,
    rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 't', version: '0' },
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(json.result?.serverInfo.name, 'cronbot');
  assert.equal(json.result?.serverInfo.version, '1.2.3');
  assert.ok(json.result?.instructions.includes('Schedule one only when the user asks'));
  assert.equal(res.headers.get('Mcp-Session-Id'), null);
});

test('tools/list returns both tools', async () => {
  const h = harness();
  const { json } = await post(h, rpc('tools/list'));
  const names = (json.result?.tools ?? []).map((t) => t.name).sort();
  assert.deepEqual(names, ['add_job', 'list_jobs']);
});

test('tools/call add_job over HTTP creates a pending mcp job', async () => {
  const h = harness();
  const { json } = await post(
    h,
    rpc('tools/call', {
      name: 'add_job',
      arguments: { text: 'check', cwd: h.cwd, context: 'Look at it.', in: '3d' },
    }),
  );
  assert.equal(json.result?.isError, false, JSON.stringify(json));
  assert.equal(json.result?.content.length, 1);
  const [job] = h.ctx.jobs.list();
  assert.equal(job?.status, 'pending');
  assert.deepEqual(job?.origin, { tool: 'mcp' });
});

test('tools/call add_job validation is a tool error, not a JSON-RPC error', async () => {
  const h = harness();
  const { json } = await post(
    h,
    rpc('tools/call', {
      name: 'add_job',
      arguments: { text: 'x', cwd: h.cwd, context: 'y', in: '3d', at: '2026-12-01' },
    }),
  );
  assert.equal(json.result?.isError, true);
  assert.ok(!('error' in json));
});

test('an unknown tool is a JSON-RPC error', async () => {
  const h = harness();
  const { json } = await post(h, rpc('tools/call', { name: 'nope', arguments: {} }));
  const err = json.error as { code: number; message: string };
  assert.equal(err.code, -32602);
  assert.equal(err.message.split('unknown tool nope').length - 1, 1);
  assert.ok(!err.message.includes('MCP error'));
});

test('no token is 401', async () => {
  const h = harness();
  const { Authorization: _, ...open } = HEADERS;
  const { res } = await post(h, rpc('tools/list'), open);
  assert.equal(res.status, 401);
});

test('a signed-in session cookie is 401', async () => {
  const h = harness();
  const sessions = new SessionStore(h.ctx.db, h.ctx.clock);
  const { code } = sessions.createLoginLink();
  const made = sessions.redeem(code, 'test');
  assert.ok(made, 'session minted');
  const { Authorization: _, ...open } = HEADERS;
  const { res, json } = await post(h, rpc('tools/list'), {
    ...open,
    Cookie: `${SESSION_COOKIE}=${made.secret}`,
    Origin: new URL(URL_).origin,
    [UI_HEADER]: '1',
  });
  assert.equal(res.status, 401);
  assert.deepEqual(json, {
    error: { code: 'unauthorized', message: 'a bearer token is required' },
  });
});

test('a foreign Origin is 403', async () => {
  const h = harness();
  const { res } = await post(h, rpc('tools/list'), { ...HEADERS, Origin: 'http://evil.example' });
  assert.equal(res.status, 403);
});

for (const method of ['GET', 'DELETE']) {
  test(`${method} /mcp is 405`, async () => {
    const h = harness();
    const res = await h.app.fetch(new Request(URL_, { method, headers: HEADERS }));
    assert.equal(res.status, 405);
  });
}
