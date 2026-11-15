// Enforces the package dependency rules (see the Package Structure table).
// It reads every workspace's package.json and scans its source imports.
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Workspace dir → the internal packages (`@cronbot/<name>`) it may depend on. */
const ALLOWED: Record<string, readonly string[]> = {
  'packages/core': [],
  'packages/protocol': [],
  'packages/client': ['protocol'],
  'packages/herdr': [],
  'packages/platform': [],
  'packages/agents': ['core'],
  // dispatch → protocol: the report mailbox validates mail with protocol's ReportSchema,
  // so the schema can't drift from the HTTP route's. protocol is a zod-only leaf: no cycle.
  'packages/dispatch': ['core', 'protocol', 'herdr', 'agents', 'platform'],
  'packages/server': ['core', 'protocol', 'dispatch'],
  'packages/testkit': ['core'],
  'apps/cli': ['core', 'protocol', 'client', 'herdr', 'agents', 'platform', 'dispatch', 'server'],
  // Later pieces. Their rules exist before their code; skipped until the dir exists.
  'apps/web': ['client', 'protocol'],
  'packages/mcp': ['client', 'protocol'],
  'packages/auth': ['core'],
};

/** Must run in a browser: no Node built-ins, no dependency but these. */
const BROWSER_SAFE: Record<string, readonly string[]> = {
  'packages/protocol': ['zod'],
  'packages/client': ['zod', '@cronbot/protocol'],
};

const TESTKIT = '@cronbot/testkit';
const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;
const RUNTIME_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const;
const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|vue)$/;

interface PackageJson {
  name?: string;
  private?: boolean;
  workspaces?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const readJson = (file: string): PackageJson =>
  JSON.parse(readFileSync(file, 'utf8')) as PackageJson;

/** Workspace dirs (relative, `/`-separated) from the root's `workspaces: ["x/*"]`. */
function listWorkspaces(root: string): string[] {
  const found: string[] = [];
  for (const glob of readJson(join(root, 'package.json')).workspaces ?? []) {
    assert.match(glob, /^[^*]+\/\*$/, `unsupported workspaces glob ${glob}`);
    const parent = glob.slice(0, -2);
    if (!existsSync(join(root, parent))) continue;
    for (const entry of readdirSync(join(root, parent), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(root, parent, entry.name, 'package.json'))) {
        found.push(`${parent}/${entry.name}`);
      }
    }
  }
  return found.sort();
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && SOURCE_EXT.test(e.name) && !e.name.endsWith('.d.ts'))
    .map((e) => join(e.parentPath, e.name));
}

/** Every module specifier in a file: static, side-effect, re-export, dynamic and require. */
function specifiers(raw: string): string[] {
  // Comments are prose ("dismissed from \"Waiting on you\""), not imports.
  const source = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  return patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1] as string));
}

/** `@scope/name/sub` → `@scope/name`; `name/sub` → `name`. */
function packageOf(spec: string): string {
  const parts = spec.split('/');
  return (spec.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)).join('/');
}

const isBuiltin = (spec: string) =>
  spec.startsWith('node:') || builtinModules.includes(packageOf(spec));

/** All rule violations in one workspace, as human-readable lines. */
function checkWorkspace(root: string, dir: string): string[] {
  const allowed = ALLOWED[dir];
  if (!allowed)
    return [`${dir}: no row in the boundaries table; add one before adding the package`];
  const pkgDir = join(root, dir);
  const pkg = readJson(join(pkgDir, 'package.json'));
  const out: string[] = [];

  const declared = new Set<string>();
  for (const field of DEP_FIELDS) {
    for (const name of Object.keys(pkg[field] ?? {})) {
      declared.add(name);
      if (!name.startsWith('@cronbot/')) continue;
      if (name === TESTKIT) {
        if (field !== 'devDependencies')
          out.push(`${dir}: ${TESTKIT} may only be a devDependency (found in ${field})`);
        continue;
      }
      if (!allowed.includes(name.slice('@cronbot/'.length))) {
        out.push(`${dir}: ${field} has ${name}; allowed: ${allowed.join(', ') || 'none'}`);
      }
    }
  }

  const browserDeps = BROWSER_SAFE[dir];
  if (browserDeps) {
    for (const field of RUNTIME_FIELDS) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        if (!browserDeps.includes(name))
          out.push(`${dir}: browser-safe package may not depend on ${name}`);
      }
    }
  }

  const scan = (sub: 'src' | 'test') => {
    for (const file of sourceFiles(join(pkgDir, sub))) {
      const where = `${dir}/${file.slice(pkgDir.length + 1)}`;
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec);
          if (target !== pkgDir && !target.startsWith(pkgDir + sep)) {
            out.push(`${where}: relative import "${spec}" reaches outside its package`);
          }
          continue;
        }
        const name = packageOf(spec);
        if (name.startsWith('@cronbot/') && /^\/(src|dist)(\/|$)/.test(spec.slice(name.length))) {
          out.push(
            `${where}: "${spec}" reaches into another package's internals; import "${name}"`,
          );
        }
        if (sub !== 'src') continue;
        if (name.startsWith('@cronbot/')) {
          if (name === TESTKIT && dir !== 'packages/testkit') {
            out.push(`${where}: src may not import ${TESTKIT}`);
          } else if (!declared.has(name)) {
            out.push(`${where}: imports ${name}, which package.json does not declare`);
          }
        }
        if (browserDeps) {
          if (isBuiltin(spec))
            out.push(`${where}: browser-safe package imports Node built-in "${spec}"`);
          else if (!browserDeps.includes(name))
            out.push(`${where}: browser-safe package imports "${spec}"`);
        }
      }
    }
  };
  scan('src');
  scan('test');
  return out;
}

function checkRepo(root: string): string[] {
  return listWorkspaces(root).flatMap((dir) => checkWorkspace(root, dir));
}

for (const dir of Object.keys(ALLOWED)) {
  const exists = existsSync(join(REPO, dir, 'package.json'));
  test(`${dir} follows the dependency rules`, { skip: !exists && 'not built yet' }, () => {
    assert.deepEqual(checkWorkspace(REPO, dir), []);
  });
}

test('every workspace has a row in the boundaries table', () => {
  assert.deepEqual(
    listWorkspaces(REPO).filter((dir) => !ALLOWED[dir]),
    [],
  );
});

test('workspace discovery finds exactly the table rows that exist on disk', () => {
  const present = listWorkspaces(REPO);
  for (const dir of Object.keys(ALLOWED)) {
    assert.equal(present.includes(dir), existsSync(join(REPO, dir, 'package.json')), dir);
  }
  for (const dir of ['packages/core', 'packages/protocol', 'packages/client', 'apps/cli']) {
    assert.ok(present.includes(dir), `${dir} should exist`);
  }
});

test('internal packages are private and named after their directory', () => {
  for (const dir of listWorkspaces(REPO)) {
    const pkg = readJson(join(REPO, dir, 'package.json'));
    if (dir === 'apps/cli') {
      assert.equal(pkg.name, 'cronbot');
      continue;
    }
    assert.equal(pkg.name, `@cronbot/${dir.split('/')[1]}`, dir);
    assert.equal(pkg.private, true, `${dir} must be private`);
  }
});

test('the checker catches each kind of violation', () => {
  const root = mkdtempSync(join(tmpdir(), 'cronbot-boundaries-'));
  try {
    const put = (rel: string, body: string | object) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
    };
    put('package.json', { workspaces: ['packages/*', 'apps/*'] });
    // core depends on herdr, which its row forbids.
    put('packages/core/package.json', {
      name: '@cronbot/core',
      dependencies: { '@cronbot/herdr': '*' },
    });
    // protocol pulls in Node and a non-zod dependency.
    put('packages/protocol/package.json', {
      name: '@cronbot/protocol',
      dependencies: { zod: '*', lodash: '*' },
    });
    put(
      'packages/protocol/src/index.ts',
      "import { readFileSync } from 'node:fs';\nimport path from 'path';\n",
    );
    // agents imports an undeclared package and reaches into core's src.
    put('packages/agents/package.json', {
      name: '@cronbot/agents',
      dependencies: { '@cronbot/core': '*' },
    });
    put(
      'packages/agents/src/index.ts',
      "export * from '@cronbot/core/src/config.js';\nconst d = await import('@cronbot/dispatch');\n",
    );
    // dispatch walks into core with a relative path; its test does too.
    put('packages/dispatch/package.json', {
      name: '@cronbot/dispatch',
      dependencies: { '@cronbot/testkit': '*' },
    });
    put(
      'packages/dispatch/src/index.ts',
      "import '../../core/src/paths.js';\nimport '@cronbot/testkit';\n",
    );
    put('packages/dispatch/test/x.test.ts', "import { paths } from '../../core/src/paths.js';\n");
    // web imports the server from a single-file component's <script> block.
    put('apps/web/package.json', {
      name: '@cronbot/web',
      dependencies: { '@cronbot/client': '*' },
    });
    put(
      'apps/web/src/Page.vue',
      "<template><div /></template>\n<script setup lang=\"ts\">\nimport { serve } from '@cronbot/server';\n</script>\n",
    );
    // a package with no row.
    put('packages/rogue/package.json', { name: '@cronbot/rogue' });

    const found = checkRepo(root).join('\n');
    const expect = [
      /packages\/core: dependencies has @cronbot\/herdr/,
      /packages\/protocol: browser-safe package may not depend on lodash/,
      /protocol\/src\/index\.ts: browser-safe package imports Node built-in "node:fs"/,
      /protocol\/src\/index\.ts: browser-safe package imports Node built-in "path"/,
      /agents\/src\/index\.ts: "@cronbot\/core\/src\/config\.js" reaches into another package's internals/,
      /agents\/src\/index\.ts: imports @cronbot\/dispatch, which package\.json does not declare/,
      /packages\/dispatch: @cronbot\/testkit may only be a devDependency/,
      /dispatch\/src\/index\.ts: relative import "\.\.\/\.\.\/core\/src\/paths\.js" reaches outside/,
      /dispatch\/src\/index\.ts: src may not import @cronbot\/testkit/,
      /dispatch\/test\/x\.test\.ts: relative import .* reaches outside/,
      /web\/src\/Page\.vue: imports @cronbot\/server, which package\.json does not declare/,
      /packages\/rogue: no row in the boundaries table/,
    ];
    for (const re of expect) assert.match(found, re);
    assert.equal(found.split('\n').length, expect.length, found);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
