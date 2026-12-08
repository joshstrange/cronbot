# Working in this repository

cronbot schedules Claude Code and Codex runs into Herdr. An npm-workspaces TypeScript monorepo. `docs/architecture.md` says what each package is and which may import which; `docs/releasing.md` covers releases and upgrades. Read those rather than guessing.

## Before every push

```sh
npm run build && npm run typecheck && npm run build:web && npm run lint && npm test
```

CI runs the same on Linux and macOS. When you touch packaging, the daemon's startup or the web build, also run the publish-bundle check:

```sh
npm run build:publish --workspace apps/cli && bash scripts/ci-bundle-check.sh
```

## Tests never touch the real install

- Use `packages/testkit` (temp state, stub `hc`, stub Herdr app, stub agent) and port 0.
- Never run the `cronbot` on PATH, never read or write the real state or config dir, never run `launchctl` or `systemctl`.
- Never run `install` from a checkout: `node apps/cli/dist/main.js install` repoints the live daemon at that checkout. To run a daemon, give it throwaway `CRONBOT_STATE_DIR` and `CRONBOT_CONFIG_DIR`, as `scripts/ci-bundle-check.sh` does.
- Script tests (`scripts/*.test.ts`) use throwaway git repos, a fake `npm` and temp dirs.

## Docs move with behaviour

A change to a command, a config key or anything a user sees updates `README.md`, the matching file in `docs/` and `skills/cronbot/SKILL.md` in the same pull request. Some of that is checked in `test/`.

## The repository is public

No personal names, home-directory paths, hostnames, tailnet addresses or links to private services in code, docs, tests, commit messages or pull request text. Fixtures and screenshots use fake data.
