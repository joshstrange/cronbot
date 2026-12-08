// scripts/release.sh against throwaway git repos: a bare "origin" in a temp folder, a clone to work in, and a stub
// `gh` first on PATH that records what it was asked and answers like GitHub would. Nothing here touches the network,
// real GitHub, or the user's git settings (global and system config are switched off).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'release.sh');
const REPO = 'someone/cronbot';

const STUB_GH = `#!/bin/sh
# Records each call, one per line, and answers the two things release.sh asks.
printf '%s\\n' "$*" >>"$STUB_DIR/gh.log"
case "$1 $2" in
"auth status") exit 0 ;;
"run list") printf 'https://github.example/actions/runs/42\\n'; exit 0 ;;
esac
echo "stub gh: unexpected call: $*" >&2
exit 1
`;

let root: string;
let origin: string;
let work: string;
let stubDir: string;
let env: NodeJS.ProcessEnv;

function sh(args: string[], cwd = work): string {
  const [cmd, ...rest] = args as [string, ...string[]];
  const r = spawnSync(cmd, rest, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}
const git = (...args: string[]): string => sh(['git', ...args]);

/** Runs release.sh. stdin is not a terminal here, as for an agent. */
function release(...args: string[]): { code: number; out: string } {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    cwd: work,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  return { code: r.status ?? -1, out: r.stdout + r.stderr };
}

function commit(subject: string): string {
  writeFileSync(join(work, 'file.txt'), `${subject}\n${Math.random()}\n`);
  git('add', 'file.txt');
  git('commit', '-q', '-m', subject);
  return git('rev-parse', 'HEAD');
}

const remoteSha = (ref: string): string =>
  sh(['git', 'rev-parse', '-q', '--verify', `${ref}^{commit}`], origin);
const remoteHas = (ref: string): boolean =>
  spawnSync('git', ['rev-parse', '-q', '--verify', ref], { cwd: origin, env }).status === 0;
const remoteRefs = (): string =>
  sh(['git', 'for-each-ref', '--format=%(refname) %(objectname)'], origin);
const tagType = (tag: string): string => sh(['git', 'cat-file', '-t', `refs/tags/${tag}`], origin);
const tagMessage = (tag: string): string =>
  sh(['git', 'tag', '-l', '--format=%(contents:subject)', tag], origin);
const ghLog = (): string => {
  const f = join(stubDir, 'gh.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cronbot-release-test-'));
  origin = join(root, 'origin.git');
  work = join(root, 'work');
  stubDir = join(root, 'stub');
  mkdirSync(stubDir);
  writeFileSync(join(stubDir, 'gh'), STUB_GH);
  chmodSync(join(stubDir, 'gh'), 0o755);
  env = {
    PATH: `${stubDir}:${process.env.PATH ?? ''}`,
    HOME: root,
    STUB_DIR: stubDir,
    RELEASE_REPO: REPO,
    RELEASE_POLL_SECONDS: '0',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  sh(['git', 'init', '-q', '--bare', '-b', 'main', origin], root);
  sh(['git', 'clone', '-q', origin, work], root);
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** main with one commit, pushed, and no release yet. */
function withMain(): string {
  const a = commit('first');
  git('push', '-q', 'origin', 'main');
  return a;
}

/** main released as v0.1.0 on release/v0.1 (by release.sh itself), then one more commit on main. All pushed. */
function withFirstRelease(): { a: string; b: string } {
  const a = withMain();
  const r = release('create:minor', '--yes', '-m', 'first release');
  assert.equal(r.code, 0, r.out);
  const b = commit('second');
  git('push', '-q', 'origin', 'main');
  return { a, b };
}

describe('the first release', () => {
  test('create:minor with no tags makes v0.1.0 on release/v0.1, both pushed at once', () => {
    const a = withMain();
    const r = release('create:minor', '--yes', '-m', 'first release');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /this is the first release: v0\.1\.0/);
    assert.match(r.out, /Release v0\.1\.0 on release\/v0\.1/);
    assert.equal(remoteSha('refs/heads/release/v0.1'), a);
    assert.equal(remoteSha('refs/tags/v0.1.0'), a);
    assert.equal(tagType('v0.1.0'), 'tag'); // annotated
    assert.equal(tagMessage('v0.1.0'), 'first release');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main'); // never left main
  });

  test('it prints the Publish run and how to watch it', () => {
    withMain();
    const r = release('create:minor', '--yes', '-m', 'first release');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Publishing v0\.1\.0: https:\/\/github\.example\/actions\/runs\/42/);
    assert.match(r.out, /gh run watch -R someone\/cronbot 42/);
    assert.match(
      ghLog(),
      /run list -R someone\/cronbot --workflow publish\.yml --branch v0\.1\.0 --event push/,
    );
  });

  test('without gh logged in it still releases, and points at the workflow page', () => {
    withMain();
    writeFileSync(join(stubDir, 'gh'), '#!/bin/sh\nexit 1\n');
    const r = release('create:minor', '--yes', '-m', 'first release');
    assert.equal(r.code, 0, r.out);
    assert.ok(remoteHas('refs/tags/v0.1.0'));
    assert.match(
      r.out,
      /https:\/\/github\.com\/someone\/cronbot\/actions\/workflows\/publish\.yml/,
    );
  });

  test('a bare create with no tags is refused, and names the first-release command', () => {
    withMain();
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /no release yet/);
    assert.match(r.out, /scripts\/release\.sh create:minor/);
    assert.equal(remoteHas('refs/heads/release/v0.1'), false);
  });

  test('create:major with no tags makes v1.0.0 on release/v1.0', () => {
    withMain();
    const r = release('create:major', '--dry-run');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Release v1\.0\.0 on release\/v1\.0/);
  });
});

describe('later releases', () => {
  test('create from main fast-forwards release/v0.1 to origin/main and tags v0.1.1', () => {
    const { a, b } = withFirstRelease();
    const r = release('create', '--yes', '-m', 'second thing');
    assert.equal(r.code, 0, r.out);
    assert.equal(remoteSha('refs/heads/release/v0.1'), b);
    assert.equal(remoteSha('refs/tags/v0.1.1'), b);
    assert.equal(remoteSha('refs/tags/v0.1.0'), a); // the old tag is untouched
    assert.equal(tagMessage('v0.1.1'), 'second thing');
  });

  test('create:minor starts release/v0.2 at origin/main, tags v0.2.0, and leaves release/v0.1 alone', () => {
    const { a, b } = withFirstRelease();
    const r = release('create:minor', '--yes', '-m', 'new line');
    assert.equal(r.code, 0, r.out);
    assert.equal(remoteSha('refs/heads/release/v0.2'), b);
    assert.equal(remoteSha('refs/tags/v0.2.0'), b);
    assert.equal(remoteSha('refs/heads/release/v0.1'), a);
  });

  test('versions are ordered as numbers, not names', () => {
    withFirstRelease();
    git('tag', '-a', 'v0.1.9', '-m', 'x', 'HEAD~1');
    git('tag', '-a', 'v0.1.10', '-m', 'x', 'HEAD~1');
    git('push', '-q', 'origin', 'v0.1.9', 'v0.1.10');
    assert.match(release('create', '--dry-run').out, /Release v0\.1\.11 on release\/v0\.1/);
    assert.match(release('create:major', '--dry-run').out, /Release v1\.0\.0 on release\/v1\.0/);
  });

  test("versions come from origin's tags: a stray local tag doesn't start a release line", () => {
    withFirstRelease();
    git('tag', '-a', 'v7.0.0', '-m', 'local only', 'HEAD');
    assert.match(release('create', '--dry-run').out, /Release v0\.1\.1 on release\/v0\.1/);
  });

  test("a local tag with the next release's name, not on origin, is refused", () => {
    withFirstRelease();
    git('tag', '-a', 'v0.1.1', '-m', 'local only', 'HEAD');
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /local tag v0\.1\.1/);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
  });

  test('create:minor is refused when its release branch already exists', () => {
    withFirstRelease();
    git('push', '-q', 'origin', 'main:refs/heads/release/v0.2');
    const r = release('create:minor', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /release\/v0\.2 already exists/);
    assert.equal(remoteHas('refs/tags/v0.2.0'), false);
  });

  test("from main: refused when the release branch can't fast-forward (it has a cherry-pick)", () => {
    withFirstRelease();
    git('checkout', '-q', '-B', 'release/v0.1', 'origin/release/v0.1');
    commit('hotfix only on the release branch');
    git('push', '-q', 'origin', 'release/v0.1');
    git('checkout', '-q', 'main');
    const before = remoteSha('refs/heads/release/v0.1');
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /has commits that aren't on main/);
    assert.equal(remoteSha('refs/heads/release/v0.1'), before);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
  });

  test('from a pushed release branch whose head is on main: tags it as it stands, main not folded in', () => {
    const { b } = withFirstRelease();
    git('checkout', '-q', '-B', 'release/v0.1', 'origin/release/v0.1');
    const fix = commit('fix that is also on main');
    // Setup: main now holds the fix, and b is no longer on it.
    git('push', '-q', '--force', 'origin', 'release/v0.1', 'release/v0.1:main');
    const r = release('create', '--yes', '-m', 'the fix');
    assert.equal(r.code, 0, r.out);
    assert.equal(remoteSha('refs/tags/v0.1.1'), fix);
    assert.equal(remoteSha('refs/heads/release/v0.1'), fix);
    assert.notEqual(remoteSha('refs/heads/release/v0.1'), b);
  });

  test("from a release branch with a commit that isn't on main: refused, nothing tagged", () => {
    withFirstRelease();
    git('checkout', '-q', '-B', 'release/v0.1', 'origin/release/v0.1');
    commit('cherry-picked fix, never on main');
    git('push', '-q', 'origin', 'release/v0.1');
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /aren't on origin\/main/);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
  });

  test('from a feature branch: refused', () => {
    withFirstRelease();
    git('checkout', '-q', '-b', 'feature/x');
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /You're on feature\/x/);
  });
});

describe('refusals', () => {
  test('uncommitted changes', () => {
    withFirstRelease();
    writeFileSync(join(work, 'file.txt'), 'edited\n');
    const before = remoteRefs();
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /uncommitted changes/);
    assert.equal(remoteRefs(), before);
  });

  test("local main has commits that aren't on origin/main", () => {
    withFirstRelease();
    commit('not pushed');
    const before = remoteRefs();
    const r = release('create', '--yes', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /your main has commits that aren't on origin\/main/);
    assert.equal(remoteRefs(), before);
  });

  test('a local main that is only behind origin/main is fine', () => {
    const { b } = withFirstRelease();
    git('reset', '-q', '--hard', 'HEAD~1');
    const r = release('create', '--yes', '-m', 'x');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /behind origin\/main/);
    assert.equal(remoteSha('refs/tags/v0.1.1'), b);
  });

  test('nothing new on main since the last release', () => {
    withFirstRelease();
    assert.equal(release('create', '--yes', '-m', 'x').code, 0);
    const before = remoteRefs();
    const r = release('create', '--yes', '-m', 'again');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /nothing new on main since v0\.1\.1/);
    assert.equal(remoteRefs(), before);
  });

  test('--yes without -m, before anything happens', () => {
    withFirstRelease();
    rmSync(join(stubDir, 'gh.log'), { force: true });
    const before = remoteRefs();
    const r = release('create', '--yes');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /--yes needs a tag message/);
    assert.equal(remoteRefs(), before);
    assert.equal(ghLog(), '');
  });

  test('without --yes, off a terminal, it refuses rather than guess', () => {
    withFirstRelease();
    const before = remoteRefs();
    const r = release('create', '-m', 'x');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /isn't a terminal/);
    assert.equal(remoteRefs(), before);
  });

  test('a message of more than one line', () => {
    withFirstRelease();
    const r = release('create', '--yes', '-m', 'one\ntwo');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /one line/);
  });

  test('unknown commands and arguments', () => {
    withFirstRelease();
    assert.match(release('deploy').out, /unknown command: deploy/);
    assert.match(release('create', 'v0.1.1').out, /unknown argument: v0\.1\.1/);
  });
});

describe('--dry-run', () => {
  test('a first release dry run says what it would do and changes nothing', () => {
    withMain();
    const before = remoteRefs();
    const r = release('create:minor', '--dry-run');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /\[dry-run\] git tag -a v0\.1\.0/);
    assert.match(
      r.out,
      /\[dry-run\] git push -q --atomic origin [0-9a-f]{40}:refs\/heads\/release\/v0\.1 refs\/tags\/v0\.1\.0/,
    );
    assert.match(r.out, /Dry run: nothing was tagged or pushed/);
    assert.equal(remoteRefs(), before);
    assert.equal(git('tag', '-l'), ''); // no local tag either
    assert.equal(git('branch', '--list', 'release/*'), '');
    assert.equal(ghLog(), '');
  });

  test('a patch dry run changes nothing, and needs no -m even with --yes', () => {
    withFirstRelease();
    const before = remoteRefs();
    const r = release('create', '--dry-run', '--yes');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Release v0\.1\.1 on release\/v0\.1/);
    assert.equal(remoteRefs(), before);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
    assert.equal(git('tag', '-l', 'v0.1.1'), '');
  });
});

/** A squash/rebase merge as GitHub makes it: one commit on main, the title and " (#N)" as its subject. */
function squash(title: string, n: number): void {
  commit(`${title} (#${n})`);
}
/** A merge commit as GitHub makes it: the title is the first line of the body. */
function mergeCommit(title: string, n: number): void {
  git('checkout', '-q', '-b', `topic-${n}`);
  commit(`work for ${title}`);
  git('checkout', '-q', 'main');
  git(
    'merge',
    '-q',
    '--no-ff',
    '-m',
    `Merge pull request #${n} from someone/topic-${n}`,
    '-m',
    title,
    `topic-${n}`,
  );
}

describe('--auto-message', () => {
  test('squash merges: the titles since the last release, oldest first, " (#N)" dropped', () => {
    withFirstRelease(); // 'second' is after v0.1.0, but it is a direct commit
    squash('Add snooze', 11);
    squash('Fix the tick on wake', 12);
    git('push', '-q', 'origin', 'main');
    const r = release('create', '--yes', '--auto-message');
    assert.equal(r.code, 0, r.out);
    assert.equal(tagMessage('v0.1.1'), 'second; Add snooze; Fix the tick on wake');
  });

  test('merge commits: the first line of the body is the title; side-branch commits are not counted', () => {
    withFirstRelease();
    mergeCommit('Add the calendar', 21);
    mergeCommit('Show whole job labels', 22);
    git('push', '-q', 'origin', 'main');
    const r = release('create', '--yes', '--auto-message');
    assert.equal(r.code, 0, r.out);
    assert.equal(tagMessage('v0.1.1'), 'second; Add the calendar; Show whole job labels');
  });

  test('a mix of squash, merge commits and a direct commit', () => {
    withMain();
    squash('Squashed one', 1);
    mergeCommit('Merged two', 2);
    commit('Direct three');
    git('push', '-q', 'origin', 'main');
    const r = release('create:minor', '--yes', '--auto-message');
    assert.equal(r.code, 0, r.out);
    assert.equal(tagMessage('v0.1.0'), 'first; Squashed one; Merged two; Direct three');
  });

  test('past about 300 characters it ends with "; and N more", and stays one line', () => {
    withMain();
    for (let i = 1; i <= 12; i++)
      squash(`Pull request number ${i} with a fairly long descriptive title`, i);
    git('push', '-q', 'origin', 'main');
    const r = release('create:minor', '--yes', '--auto-message');
    assert.equal(r.code, 0, r.out);
    const msg = tagMessage('v0.1.0');
    assert.ok(msg.length <= 300, `${msg.length}: ${msg}`);
    assert.match(msg, /^first; Pull request number 1 with .*; and \d+ more$/);
    assert.ok(!msg.includes('number 12'));
    // 13 titles in all: the count says how many were left out.
    const shown = msg.replace(/; and \d+ more$/, '').split('; ').length;
    assert.equal(Number(/and (\d+) more$/.exec(msg)?.[1]), 13 - shown);
  });

  test('it prints the message on a dry run, and tags nothing', () => {
    withFirstRelease();
    const r = release('create', '--auto-message', '--dry-run');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /message: second/);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
  });

  test('-m together with --auto-message is refused', () => {
    withFirstRelease();
    const r = release('create', '--yes', '-m', 'mine', '--auto-message');
    assert.notEqual(r.code, 0);
    assert.match(r.out, /-m and --auto-message together/);
    assert.equal(remoteHas('refs/tags/v0.1.1'), false);
  });
});

describe('the release: line', () => {
  test('a real push ends with "release: vX.Y.Z", after the Publishing lines', () => {
    withMain();
    const r = release('create:minor', '--yes', '-m', 'first release');
    assert.equal(r.code, 0, r.out);
    const lines = r.out.trimEnd().split('\n');
    assert.equal(lines[lines.length - 1], 'release: v0.1.0');
    assert.ok(lines.findIndex((l) => l.startsWith('Publishing')) < lines.length - 1);
  });

  test('a later release names its own tag', () => {
    withFirstRelease();
    const r = release('create', '--yes', '-m', 'again');
    assert.match(r.out.trimEnd(), /\nrelease: v0\.1\.1$/);
  });

  test('a dry run prints no release: line', () => {
    withMain();
    const r = release('create:minor', '--yes', '-m', 'x', '--dry-run');
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^release: /m);
  });
});
