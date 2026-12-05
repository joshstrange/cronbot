// Guards on the GitHub Actions workflows (.github/workflows/*.yml).
//
// An expression such as ${{ github.ref_name }} inside a run: body is pasted into the script before bash reads it, so a
// crafted value (a tag or branch name, a PR title) would run as code. Values must reach the shell through the step's
// env: instead. This checks every run: body of every workflow for any ${{ at all.
//
// Every action is pinned to a full commit SHA, with its version in a comment, so a moved tag upstream can't change
// what runs (above all in the job that can publish to npm).
//
// The repo has no YAML parser, so this reads the files by line: a run: key's body is its own value plus every line
// after it indented further than the key. The tests below check the reader on planted examples.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../.github/workflows');
const FILES = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
const read = (f: string): string => readFileSync(join(DIR, f), 'utf8');

const indentOf = (line: string): number => /^ */.exec(line)?.[0].length ?? 0;

/** Every run: body in a workflow, with the line it starts on. */
export function runBodies(yaml: string): { line: number; body: string }[] {
  const lines = yaml.split('\n');
  const found: { line: number; body: string }[] = [];
  lines.forEach((text, i) => {
    const m = /^(\s*)(-\s+)?run:(.*)$/.exec(text);
    if (!m) return;
    const keyIndent = (m[1]?.length ?? 0) + (m[2]?.length ?? 0);
    const body = [m[3] ?? ''];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? '';
      if (next.trim() !== '' && indentOf(next) <= keyIndent) break;
      body.push(next);
    }
    found.push({ line: i + 1, body: body.join('\n') });
  });
  return found;
}

/** Lines of run: bodies that hold an expression. */
export function unsafeRuns(yaml: string): number[] {
  return runBodies(yaml)
    .filter((r) => r.body.includes('${{'))
    .map((r) => r.line);
}

/** uses: lines that don't name an action at a full commit SHA with its version in a comment. */
export function unpinned(yaml: string): string[] {
  return yaml
    .split('\n')
    .filter((l) => /^\s*(-\s+)?uses:/.test(l))
    .filter((l) => !/uses:\s+\.\//.test(l)) // a workflow in this repo
    .filter((l) => !/uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(\.\d+)*\s*$/.test(l))
    .map((l) => l.trim());
}

describe('the checks themselves', () => {
  test('an expression in a run: body is caught, in env: it is not', () => {
    const bad = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - name: x',
      '        run: echo ${{ inputs.tag }}',
      '      - name: y',
      '        run: |',
      '          echo hi',
      '',
      '          echo ${{github.event.pull_request.title}}',
      '      - run: >-',
      '          echo ${{ github.ref_name }}',
      '',
    ].join('\n');
    assert.deepEqual(unsafeRuns(bad), [5, 7, 11]);
    const good = [
      'jobs:',
      '  a:',
      '    runs-on: ${{ matrix.os }}',
      '    steps:',
      '      - name: x',
      '        env:',
      '          TAG: ${{ github.ref_name }}',
      '        run: |',
      '          echo "$TAG" "${HOME}"',
      '      - name: after',
      '        if: ${{ always() }}',
      '        run: echo done',
      '',
    ].join('\n');
    assert.deepEqual(unsafeRuns(good), []);
    assert.equal(runBodies(good).length, 2);
  });

  test('an unpinned action is caught; a pinned one and a local workflow are not', () => {
    const yaml = [
      '      - uses: actions/checkout@v4',
      '        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
      '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      '    uses: ./.github/workflows/ci.yml',
    ].join('\n');
    assert.deepEqual(unpinned(yaml), [
      '- uses: actions/checkout@v4',
      'uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
    ]);
  });
});

describe('workflow hygiene', () => {
  test('there are workflows to check', () => {
    assert.ok(FILES.includes('ci.yml'));
    assert.ok(FILES.includes('publish.yml'));
  });

  for (const file of FILES) {
    test(`${file}: no \${{ ... }} inside a run: body`, () => {
      const yaml = read(file);
      assert.ok(runBodies(yaml).length > 0, 'found no run: bodies; is the reader still right?');
      assert.deepEqual(unsafeRuns(yaml), [], `expressions in run: bodies starting on these lines`);
    });

    test(`${file}: every action pinned to a full commit SHA, with the version in a comment`, () => {
      assert.deepEqual(unpinned(read(file)), []);
    });
  }

  test('publish.yml: only the publish job can mint an OIDC token, and it runs in the npm environment', () => {
    const yaml = read('publish.yml');
    assert.match(yaml, /^permissions: \{\}$/m);
    assert.equal(yaml.match(/id-token: write/g)?.length, 1);
    const publish = yaml.slice(yaml.indexOf('\n  publish:\n'), yaml.indexOf('\n  release:\n'));
    assert.ok(publish.length > 0);
    assert.match(publish, /id-token: write/);
    assert.match(publish, /environment:\n\s+name: npm\n/);
    // It runs nothing from the repo or its dependencies: no checkout, no npm ci.
    assert.doesNotMatch(publish, /actions\/checkout|npm ci|npm install(?! -g npm@\d+\.\d+\.\d+\n)/);
  });

  test('publish.yml: runs on release tags, and runs ci.yml first', () => {
    const yaml = read('publish.yml');
    assert.match(yaml, /on:\n {2}push:\n {4}tags: \['v\*\.\*\.\*'\]\n/);
    assert.match(yaml, /uses: \.\/\.github\/workflows\/ci\.yml/);
    assert.match(read('ci.yml'), /^ {2}workflow_call:$/m);
    assert.match(yaml, /needs: \[validate, ci\]/);
  });
});
