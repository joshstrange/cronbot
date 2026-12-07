import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { ensureStateDir, paths } from '@cronbot/core';
import { getPlatform } from '@cronbot/platform';
import { ensureToken } from '@cronbot/server';
import { doubleQuote, isDryInstall, runCommands, shimPath, waitUntilUnloaded } from './service.js';
import { pinnedDirs, serviceOptions } from '../service-paths.js';
import { linkSkill, skillLinkState, skillSource, skillTargets } from '../skill.js';
import type { Env } from '../env.js';
import type { Register } from './types.js';

function writeFile(path: string, contents: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(path, mode);
}

const tilde = (p: string): string => {
  const home = homedir();
  return p === home || p.startsWith(home + '/') ? `~${p.slice(home.length)}` : p;
};

/**
 * Link cronbot's skill into each agent that is installed here, so "check back on
 * this in a week" becomes a job. A link, not a copy: an upgrade updates the skill.
 * `want` is the --skill / --no-skill choice; without one, a link cronbot made
 * before is refreshed, and a new one is offered on a terminal.
 */
async function installSkill(env: Env, want: boolean | undefined): Promise<void> {
  const source = skillSource();
  if (source === null) {
    env.out('skill: this build has no skills/cronbot; skipped\n');
    return;
  }
  const todo: string[] = [];
  let offer = false;
  for (const t of skillTargets(env.vars)) {
    const state = skillLinkState(t.link, source);
    if (state === 'linked') {
      env.out(`skill: ${tilde(t.link)} is linked\n`);
    } else if (state === 'foreign') {
      env.out(`skill: ${tilde(t.link)} exists and isn't cronbot's link; left alone\n`);
    } else if (want === false) {
      continue;
    } else {
      if (state === 'missing') offer = true;
      todo.push(t.link);
    }
  }
  if (todo.length === 0) return;
  let yes = want === true || !offer;
  if (!yes) {
    const answer = await env.confirm(
      `Link the cronbot skill into ${todo.map(tilde).join(' and ')}, so your agents can schedule follow-ups? It updates with cronbot.`,
    );
    if (answer === null) {
      env.out('skill: not linked (no terminal to ask); run cronbot install --skill to link it\n');
      return;
    }
    yes = answer;
  }
  if (!yes) {
    env.out('skill: not linked; run cronbot install --skill to link it later\n');
    return;
  }
  for (const link of todo) {
    linkSkill(link, source);
    env.out(`skill: linked ${tilde(link)} -> ${tilde(source)}\n`);
  }
}

export const install: Register = (program, env) => {
  program
    .command('install')
    .description(
      'write the shim and the daemon service, create the token, start the daemon, and offer to link the skill',
    )
    .option('--skill', "link cronbot's skill into Claude Code and Codex without asking")
    .option('--no-skill', "don't link the skill")
    .action(async (o: { skill?: boolean }) => {
      ensureStateDir();
      const options = serviceOptions();
      const node = options.nodePath;
      const entry = options.cliPath;
      const shim = shimPath();
      const exports = Object.entries(pinnedDirs())
        .map(([k, v]) => `export ${k}=${doubleQuote(v)}\n`)
        .join('');
      writeFile(
        shim,
        `#!/bin/sh\n${exports}exec ${doubleQuote(node)} ${doubleQuote(entry)} "$@"\n`,
        0o755,
      );
      env.out(`wrote ${shim}\n`);

      ensureToken();
      env.out(`token: ${paths().token}\n`);

      const platform = getPlatform();
      const files = platform.serviceFiles(options);
      for (const f of files) {
        writeFile(f.path, f.contents);
        env.out(`wrote ${f.path}\n`);
      }

      const commands = platform.installCommands(files);
      const stops = commands.filter((cmd) => cmd.includes('bootout'));
      runCommands(env, stops, () => true);
      if (stops.length > 0 && !isDryInstall(env)) {
        await waitUntilUnloaded(() => platform.serviceLoaded());
      }
      runCommands(
        env,
        commands.filter((cmd) => !stops.includes(cmd)),
        () => false,
      );
      await installSkill(env, o.skill);
      env.out(`installed. If the server needs a restart: ${platform.restartHint()}\n`);
    });
};
