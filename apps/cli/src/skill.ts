// The cronbot skill: the SKILL.md that teaches Claude Code (and Codex) to turn
// "check back on this in a week" into `cronbot add`. `cronbot install` links it
// into each agent's skills dir rather than copying it, so an upgrade of the
// package updates the skill too.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { cliEntry } from './service-paths.js';

const SKILL = 'cronbot';

export interface SkillTarget {
  agent: 'claude' | 'codex';
  /** The agent's own config dir: `~/.claude` (or `$CLAUDE_CONFIG_DIR`), `~/.codex` (or `$CODEX_HOME`). */
  home: string;
  /** Where the link goes: `<home>/skills/cronbot`. */
  link: string;
}

/**
 * The skill dir this cronbot ships, or null when the build has none. An installed
 * package has it at `<package>/skills/cronbot`. Run from a checkout, it is the
 * repo's own `skills/cronbot`, so edits there reach the linked skill at once.
 */
export function skillSource(entry: string = cliEntry()): string | null {
  const pkg = resolve(dirname(entry), '..');
  const candidates = [join(pkg, 'skills', SKILL)];
  const repo = resolve(pkg, '..', '..');
  try {
    const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      name?: string;
    };
    if (manifest.name === 'cronbot-workspace') candidates.unshift(join(repo, 'skills', SKILL));
  } catch {
    // Not a checkout.
  }
  return candidates.find((dir) => existsSync(join(dir, 'SKILL.md'))) ?? null;
}

/** The agents whose config dir exists here, with where cronbot's skill link goes for each. */
export function skillTargets(vars: NodeJS.ProcessEnv): SkillTarget[] {
  const home = homedir();
  const homes: [SkillTarget['agent'], string][] = [
    ['claude', vars['CLAUDE_CONFIG_DIR'] || join(home, '.claude')],
    ['codex', vars['CODEX_HOME'] || join(home, '.codex')],
  ];
  return homes
    .filter(([, dir]) => existsSync(dir))
    .map(([agent, dir]) => ({ agent, home: dir, link: join(dir, 'skills', SKILL) }));
}

/**
 * What is at a target's link now:
 * - `missing`: nothing.
 * - `linked`: a symlink to `source`.
 * - `stale`: a symlink to some other cronbot skill dir (an install under another
 *   Node, or a removed one) or a dangling symlink. cronbot made it; replacing it is safe.
 * - `foreign`: a real directory or file, or a symlink to something else. Never touched.
 */
export function skillLinkState(
  link: string,
  source: string,
): 'missing' | 'linked' | 'stale' | 'foreign' {
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    return 'missing';
  }
  if (!stat.isSymbolicLink()) return 'foreign';
  const points = resolve(dirname(link), readlinkSync(link));
  if (points === resolve(source)) return 'linked';
  if (!existsSync(points)) return 'stale';
  return points.endsWith(join('skills', SKILL)) ? 'stale' : 'foreign';
}

/** Point `link` at `source`, replacing a stale link. Callers check the state first. */
export function linkSkill(link: string, source: string): void {
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(source, link);
}

/** Remove `link` when it is cronbot's (linked or stale). True when it removed one. */
export function unlinkSkill(link: string, source: string | null): boolean {
  // With no source of its own, only a dangling link or one to a cronbot skill dir is cronbot's.
  const state = skillLinkState(link, source ?? join(link, '..', '.cronbot-no-source'));
  if (state !== 'linked' && state !== 'stale') return false;
  rmSync(link, { force: true });
  return true;
}
