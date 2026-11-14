import '@cronbot/testkit/env';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { useStubs } from '@cronbot/testkit';
import { callJson, herdr, HerdrError } from '../src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'cronbot-herdr-'));
function script(name: string, body: string): string {
  const file = join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof HerdrError, `expected HerdrError, got ${String(e)}`);
    return e.code;
  }
  assert.fail('expected a rejection');
}

test('hc error JSON on stderr with a nonzero exit gives code=kind', async () => {
  const bin = script(
    'hc-err',
    `process.stderr.write(JSON.stringify({error:{kind:'name_taken',message:'taken',hint:''}}));process.exit(1)`,
  );
  await assert.rejects(callJson(bin, ['run'], 5000), (e: unknown) => {
    assert.ok(e instanceof HerdrError);
    assert.equal(e.code, 'name_taken');
    assert.equal(e.message, 'taken');
    return true;
  });
});

test('herdr-app {"error":"x"} on stdout with exit 1 gives app_error', async () => {
  const bin = script('app-err', `process.stdout.write('{"error":"x"}');process.exit(1)`);
  assert.equal(await codeOf(callJson(bin, ['ls'], 5000)), 'app_error');
});

test('plain text with exit 2 gives unreachable', async () => {
  const bin = script('app-down', `process.stderr.write('no window\\n');process.exit(2)`);
  assert.equal(await codeOf(callJson(bin, ['ls'], 5000)), 'unreachable');
});

test('a missing binary gives no_herdr', async () => {
  assert.equal(await codeOf(callJson(join(dir, 'does-not-exist'), [], 5000)), 'no_herdr');
});

test('a timeout gives timeout', async () => {
  const bin = script('slow', `setTimeout(()=>{},10000)`);
  assert.equal(await codeOf(callJson(bin, [], 200)), 'timeout');
});

test('empty output with exit 0 gives unparseable', async () => {
  const bin = script('empty', ``);
  assert.equal(await codeOf(callJson(bin, [], 5000)), 'unparseable');
});

test('JSON on stdout with exit 0 is returned', async () => {
  const bin = script('ok', `process.stdout.write('{"a":1}')`);
  assert.deepEqual(await callJson(bin, [], 5000), { a: 1 });
});

test('spaceId finds the space by exact name and ignores machine spaces', async () => {
  useStubs();
  process.env['STUB_HERDR_SPACES'] = JSON.stringify([
    { id: 'spRemote', name: 'cronbot', machine: 'box', tabs: [] },
    { id: 'spNear', name: 'cronbot-2', machine: null, tabs: [] },
    { id: 'spLocal', name: 'cronbot', machine: null, tabs: [] },
  ]);
  try {
    assert.deepEqual(await herdr.spaceId('cronbot'), { id: 'spLocal', isNew: false });
    const fresh = await herdr.spaceId('nope');
    assert.equal(fresh.isNew, true);
    assert.match(fresh.id, /^sp[0-9a-f]{32}$/);
  } finally {
    delete process.env['STUB_HERDR_SPACES'];
  }
});

test('mintId prefixes tb and sp', () => {
  assert.match(herdr.mintId('tb'), /^tb[0-9a-f]{32}$/);
});

const runArgs = {
  name: 'cb-job',
  cwd: '/home/test/proj',
  labels: { cronbot: '1', 'herdr.tab': 'tbX' },
  argv: ['claude', '--flag'],
  rm: true,
};

test('run builds the hc argv and returns the address and name', async () => {
  const stubs = useStubs();
  assert.deepEqual(await herdr.run(runArgs), { address: 't42', name: 'cb-job' });
  assert.deepEqual(stubs.calls(), [
    [
      'hc',
      'run',
      '--bg',
      '--json',
      '--no-parent',
      '--outlive-parent',
      '--rm',
      '--name',
      'cb-job',
      '--cwd',
      '/home/test/proj',
      '--label',
      'cronbot=1',
      '--label',
      'herdr.tab=tbX',
      '--',
      'claude',
      '--flag',
    ],
  ]);
});

test('run retries once with -2 on name_taken, and says which name it used', async () => {
  const stubs = useStubs();
  process.env['STUB_HC_NAME_TAKEN'] = '1';
  assert.deepEqual(await herdr.run({ ...runArgs, rm: false }), {
    address: 't42',
    name: 'cb-job-2',
  });
  const runs = stubs.calls().filter((c) => c[1] === 'run');
  assert.equal(runs.length, 2);
  assert.equal(runs[0]?.[runs[0].indexOf('--name') + 1], 'cb-job');
  assert.equal(runs[1]?.[runs[1].indexOf('--name') + 1], 'cb-job-2');
  assert.ok(!runs[0]?.includes('--rm'));
});

test('run uses the caller retryName on name_taken when given', async () => {
  const stubs = useStubs();
  process.env['STUB_HC_NAME_TAKEN'] = '1';
  assert.deepEqual(await herdr.run({ ...runArgs, retryName: 'cb-jo-2' }), {
    address: 't42',
    name: 'cb-jo-2',
  });
  const names = stubs
    .calls()
    .filter((c) => c[1] === 'run')
    .map((c) => c[c.indexOf('--name') + 1]);
  assert.deepEqual(names, ['cb-job', 'cb-jo-2']);
});

test('terminals passes every label as --label k=v', async () => {
  const stubs = useStubs();
  stubs.setLive([
    { address: 't1', labels: { cronbot: '1', 'cronbot.job': 'j1' } },
    { address: 't2', labels: { cronbot: '1', 'cronbot.job': 'j2' } },
  ]);
  const hits = await herdr.terminals({ cronbot: '1', 'cronbot.job': 'j2' });
  assert.deepEqual(
    hits.map((t) => t.address),
    ['t2'],
  );
  assert.deepEqual(stubs.calls(), [
    ['hc', 'ls', '--json', '--label', 'cronbot=1', '--label', 'cronbot.job=j2'],
  ]);
});

test('label, keep, kill, alive, rename, focusCommand, serverStatus', async () => {
  const stubs = useStubs();
  stubs.setLive([{ address: 't1', labels: { cronbot: '1' } }]);
  await herdr.label('t1', { 'cronbot.run': 'r1' });
  await herdr.keep('t1', true);
  await herdr.keep('t1', false);
  assert.equal(await herdr.alive('t1'), true);
  await herdr.kill('t1');
  assert.equal(await herdr.alive('t1'), false);
  await herdr.rename('tab', 'tbX', '⏰ x');
  assert.deepEqual((await herdr.serverStatus())['version'], '0.0.0-stub');
  const calls = stubs.calls();
  assert.deepEqual(calls[0], ['hc', 'label', 't1', 'cronbot.run=r1']);
  assert.deepEqual(calls[1], ['hc', 'keep', 't1']);
  assert.deepEqual(calls[2], ['hc', 'keep', 't1', '--off']);
  assert.ok(calls.some((c) => c.join(' ') === 'hc kill t1'));
  assert.ok(calls.some((c) => c.join(' ') === 'herdr-app do tab.rename --id tbX --name ⏰ x'));
  assert.deepEqual(herdr.focusCommand('t1').slice(1), ['do', 'agent.focus', '--terminal', 't1']);
});

test('waitAdopted sees a tab adopted from a logged hc run', async () => {
  useStubs();
  assert.equal(await herdr.waitAdopted('tbA', 2, 10), false);
  await herdr.run({ ...runArgs, labels: { 'herdr.space': 'spTest', 'herdr.tab': 'tbA' } });
  assert.equal(await herdr.waitAdopted('tbA', 2, 10), true);
});

test('waitAdopted sees a tab adopted from an hc label call', async () => {
  useStubs();
  await herdr.label('t9', { 'herdr.space': 'spTest', 'herdr.tab': 'tbB' });
  assert.equal(await herdr.waitAdopted('tbB', 2, 10), true);
});

test('an unreachable window surfaces as HerdrError unreachable', async () => {
  useStubs();
  process.env['STUB_HERDR_MODE'] = 'unreachable';
  assert.equal(await codeOf(herdr.spaces()), 'unreachable');
});
