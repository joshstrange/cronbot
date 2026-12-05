# Releasing

How a change gets from `main` to npm. One command makes a release: it tags
the release and pushes the tag. Pushing the tag starts the Publish workflow
on GitHub Actions, which checks the tag, runs CI on it, publishes the
`cronbot` package to npm and makes a GitHub Release. Nobody needs to watch it.

## Contents

- [The model](#the-model)
- [Commands](#commands)
- [Upgrading an installed copy](#upgrading-an-installed-copy)
- [What the Publish workflow does](#what-the-publish-workflow-does)
- [Versions and npm dist-tags](#versions-and-npm-dist-tags)
- [When a release fails](#when-a-release-fails)
- [Safety rules](#safety-rules)
- [One-time setup](#one-time-setup)

## The model

- `main` is where work is merged, through pull requests that pass CI. Nothing
  is published from `main` directly.
- A release is an annotated tag `vX.Y.Z` on a branch `release/vX.Y`. The tag's
  message is one line saying what's new. It becomes the GitHub Release's
  notes.
- A patch release (`v0.1.3`) is `main` fast-forwarded into the current release
  branch, then tagged.
- A minor or major release (`v0.2.0`, `v1.0.0`) starts a new release branch at
  `main`.
- The first release is `v0.1.0` on `release/v0.1`, made with `create:minor`.
- A tag's commit must be on `main` (an ancestor of `origin/main`). Release
  branches take direct pushes, and only `main` is guarded by a pull request,
  so the Publish workflow refuses a tag whose commit is not on `main`. A fix
  that can't wait for the rest of `main` still goes through a pull request
  into `main` first. A cherry-pick onto a release branch is a new commit that
  is not on `main`, so it can't be released.
- There are no version-bump commits. `apps/cli/package.json` keeps the
  placeholder version `0.0.0`. The Publish workflow writes the tag's version
  into it just before it builds, and the tag is the only record of a version.
- No one approves a publish. Making the tag is the decision, and CI must pass
  on its commit.

GitHub rulesets hold this in place (see [one-time setup](#one-time-setup)):

- Tags `v*` can't be moved or deleted once pushed.
- Branches `release/v*` can't be force-pushed or deleted. Fast-forward pushes,
  which `release.sh` makes, are fine.
- `main` takes changes only through a pull request with CI passing.

## Commands

`scripts/release.sh` does all of it. It needs `git`. With `gh` installed and
logged in, it also prints the address of the Publish run.

```sh
# The first release: v0.1.0 on release/v0.1. Run from main.
scripts/release.sh create:minor -m "First release"

# Release what's on main: fast-forward origin/main into release/vX.Y, tag the
# next patch, push both. Run from main.
scripts/release.sh create -m "Snooze from the web UI; fix the tick on wake"

# Start a new minor or major line at origin/main (release/v0.2 and v0.2.0,
# say). Run from main.
scripts/release.sh create:minor -m "..."
scripts/release.sh create:major -m "..."

# Release a release branch as it stands. Run from that branch, pushed. Its
# head must already be on main, so this is only for a branch left behind main
# on purpose.
git checkout release/v0.1
scripts/release.sh create -m "..."

# Let the script write the message: the titles of the pull requests merged
# since the last release, joined with "; ". For a pipeline, with --yes.
scripts/release.sh create --auto-message --yes

# See what any of them would do, changing nothing.
scripts/release.sh create --auto-message --dry-run
```

- `--auto-message` (for `create`, `create:minor` and `create:major`) stands in
  for `-m`, and `--yes` needs one or the other. It reads the first-parent
  history of `origin/main` since the previous release tag, oldest first. A
  squash or rebase merge's subject is the title, less a trailing ` (#N)`. A
  merge commit (`Merge pull request #N from ...`) carries the title as the
  first line of its body. A commit pushed straight to `main` counts by its
  subject. The message stays one line and, past about 300 characters, ends
  `; and N more`, so it reads as a GitHub Release heading. `-m` and
  `--auto-message` together are refused, and so is `--auto-message` when
  nothing has merged since the last release.
- After a successful push, never on `--dry-run`, the last line printed is
  `release: vX.Y.Z`, the tag that was pushed. Automation reads the tag from
  that line.

- With no release yet, a bare `create` is refused: there is no release line to
  patch. It names the command for the first release. `create:major` with no
  release yet makes `v1.0.0`.
- It asks before tagging, and only on a terminal. Agents pass `--yes`, and
  `-m` with it: `--yes` without `-m` is refused. Without a terminal and
  without `--yes` it refuses rather than guess.
- The next version comes from origin's tags, never local ones, so a stray
  local tag can't start a release line.
- It stops, saying what to run, when:
  - `git fetch origin --tags` fails. Usually a local tag differs from
    origin's; delete it with `git tag -d <tag>`.
  - There are uncommitted changes.
  - From `main`, the release branch has commits that `main` doesn't, so it
    can't fast-forward.
  - Your `main` has commits that aren't on `origin/main`. Only `origin/main`
    is released. (A `main` that is merely behind is fine.)
  - The next tag is already on origin (someone released meanwhile: run it
    again), or you have a local tag of that name that origin doesn't (delete
    it).
  - Nothing is new on `main` since the last release.
  - `create:minor` or `create:major` would start a release branch that
    already exists.
- The branch and tag go up in one push, all or nothing. GitHub refuses it if
  the branch wouldn't fast-forward.
- It prints the Publish run's address and how to watch it
  (`gh run watch -R joshstrange/cronbot <run id>`). Without `gh`, it prints the
  workflow's page instead.

## Upgrading an installed copy

For a machine that runs cronbot from npm. Once a release is pushed, in a
checkout of the repository (or from anywhere, with the script's path):

```sh
scripts/upgrade-local.sh 0.1.4        # the tag is v0.1.4
```

It waits until npm has `cronbot@0.1.4` (up to 30 minutes: the Publish workflow
runs CI on both OSes before it publishes), runs `npm install -g cronbot@0.1.4`,
then `install --skill` from the newly installed package's own `dist/main.js`,
which repoints the launcher and the service and restarts the daemon. It then
asks the daemon's `/v1/health` (on the port in `config.toml`, 7477 by default)
whether it is up and reports `0.1.4`. Its last line says what happened:
`upgraded: 0.1.3 -> 0.1.4`, `skipped: dev build at <path>`, or `failed: ...`
(then it also names the version to go back to).

- **A dev build is left alone.** If the launcher in the state dir
  (`CRONBOT_STATE_DIR` is honoured), the LaunchAgent or the systemd unit runs
  cronbot from anywhere but an npm install (a git checkout, after
  `node apps/cli/dist/main.js install` there), nothing changes and the script
  exits 0. `--force` installs the npm release over it.
- **Node and npm.** `NODE` and `NPM` from the environment, else the ones on
  `PATH`; the script says which it used. A service account whose shell has no
  nvm loaded sets them, for example
  `NODE=/path/to/node NPM=/path/to/npm scripts/upgrade-local.sh 0.1.4`.
- A pipeline chains the two: `release.sh create --auto-message --yes`, read
  the version from the `release: vX.Y.Z` line, then `upgrade-local.sh X.Y.Z`.

## What the Publish workflow does

`.github/workflows/publish.yml` runs on every pushed tag that looks like
`v*.*.*`. Its jobs run in order, and each needs the one before to pass.

1. **validate**:
   - The tag matches `^v[0-9]+\.[0-9]+\.[0-9]+$` and is annotated (asked of
     GitHub's API, since a checkout can hold a tag as a lightweight one).
   - Its commit is on the branch `release/vX.Y` with the tag's own major and
     minor, and is an ancestor of `origin/main`.
   - It works out the npm dist-tag (below).
2. **ci**: the whole of `.github/workflows/ci.yml`, called as a reusable
   workflow, on the tag: build, typecheck, web build, lint, tests, the publish
   bundle and its tarball check, and `scripts/ci-bundle-check.sh`, on Linux
   and macOS. The tag's commit was already tested on `main`, but running CI
   again on the tag is simpler and surer than looking up that run's result,
   and a release is rare enough that the few minutes don't matter.
3. **build**:
   - Checks out the commit validate checked, and installs with `npm ci`, with
     no cache.
   - Writes the tag's version into `apps/cli/package.json`. If the manifest
     has no `repository` field, it adds one naming this GitHub repo, because
     npm's provenance check needs it. If it has one that names another repo,
     the job fails.
   - Builds the bundle (`npm run build:publish --workspace apps/cli`), checks
     that `cronbot --version` prints the tag's version, and runs
     `scripts/ci-bundle-check.sh` on it.
   - Packs it with `npm pack`, checks the tarball's version, and keeps the
     tarball as the run's `package` artifact.
4. **publish**, in the GitHub environment `npm`:
   - Installs npm 11.21.3. Trusted publishing needs npm 11.5.1 or later; the
     version is pinned so a new npm can't change a publish unannounced.
   - Takes the tarball from build. It checks out nothing and installs
     nothing else, so no code from the repo or its dependencies runs in the
     one job that can publish.
   - If that version is already on npm, it publishes nothing: that is the
     hand-made first publish, or a re-run after an earlier attempt got that
     far. If npm records that version as built from another commit, it fails
     instead.
   - Otherwise it runs
     `npm publish <tarball> --access public --provenance --tag <dist-tag>`.
     npm trusted publishing authenticates it with the job's OIDC token
     (`id-token: write`). There is no npm token in the repo. The package gets
     a provenance statement linking it to this run and commit.
5. **release**: makes the GitHub Release for the tag, with the tag's message
   and a link to the npm version as its notes. A release on an older line is
   not marked as GitHub's latest.

Only one run per tag goes at a time, and a run is never cancelled part way.

### How `cronbot --version` knows the version

`apps/cli/src/version.ts` reads `version` from the package's own
`package.json` at run time, one level above `dist/`. The published tarball's
`package.json` is the stamped one, so an installed `cronbot --version` reports
the published version with no change to the source. A build from the repo
reports `0.0.0`.

## Versions and npm dist-tags

npm's `latest` dist-tag, which `npm install cronbot` follows, goes only to the
highest release. A patch to an older line (`v0.1.4` after `v0.2.0` exists) is
published under `latest-0.1` instead, so `npm install cronbot` never goes
backwards. Install an older line with `npm install cronbot@latest-0.1`.

## When a release fails

A tag can't be moved or deleted, and an npm version can't be published twice.
So a release that fails is never fixed in place:

- If validate or CI fails, nothing was published. Fix the cause through a pull
  request into `main`, then release again. That makes the next version; the
  failed one is skipped.
- If a job failed for a reason outside the code (npm or GitHub was down),
  re-run the failed jobs: `gh run rerun <run id> --failed -R joshstrange/cronbot`.
  Publish skips a version already on npm from the same commit, and release
  skips a GitHub Release that already exists.
- To take a bad version out of use, deprecate it
  (`npm deprecate cronbot@0.1.3 "<why>"`) and release a fix. Don't unpublish.

## Safety rules

- Values reach a shell only through `env:`, never as an expression inside a
  `run:` body, where a crafted value would be pasted into the script and run.
  `scripts/workflow-hygiene.test.ts` checks every workflow for any `${{`
  inside a `run:` body.
- Every action is pinned to a full commit SHA, with its version in a comment.
  The hygiene test checks every workflow.
- Only the publish job can mint an OIDC token (`id-token: write`), and only it
  runs in the `npm` environment. The workflow's default permissions are none;
  each job asks for what it needs. The hygiene test checks this too.
- The publish job runs no code from the repo or its dependencies. `npm ci`,
  which runs dependencies' install scripts, happens in build, which has no
  token to publish with.
- The tag is checked against `^v[0-9]+\.[0-9]+\.[0-9]+$` before anything is
  built, and its commit must be on `main` and on its release branch.
- npm's trusted publisher names this repo, `publish.yml` and the `npm`
  environment exactly, so no other workflow, branch or fork can publish
  `cronbot`.
- `scripts/release.sh` is tested against throwaway git repos
  (`scripts/release.test.ts`).

## One-time setup

The repo is `joshstrange/cronbot` on GitHub, public. In the commands below,
`REPO=joshstrange/cronbot`.

### 1. The GitHub repo

Create it, public, and push `main` to it:

```sh
gh repo create "$REPO" --public --source . --push
```

`publish.yml` must be on `main`'s history, and therefore in the tagged commit,
for a tag push to run it.

### 2. Rulesets

Three rulesets: Settings, Rules, Rulesets, or with `gh api`.

`main`: a pull request with CI passing, no force-push, no deletion. The
required checks are the CI job's two matrix runs.

```sh
gh api -X POST "repos/$REPO/rulesets" --input - <<'EOF'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "test (ubuntu-latest)" },
          { "context": "test (macos-latest)" } ] } }
  ]
}
EOF
```

`release/v*`: no force-push, no deletion. Direct fast-forward pushes stay
allowed, because `release.sh` makes them.

```sh
gh api -X POST "repos/$REPO/rulesets" --input - <<'EOF'
{
  "name": "release branches",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/release/v*"], "exclude": [] } },
  "rules": [ { "type": "deletion" }, { "type": "non_fast_forward" } ]
}
EOF
```

`v*` tags: can be created, but never moved or deleted. Leave its bypass list
empty, so it holds for admins too.

```sh
gh api -X POST "repos/$REPO/rulesets" --input - <<'EOF'
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [ { "type": "update" }, { "type": "deletion" } ]
}
EOF
```

### 3. The `npm` environment

Settings, Environments, New environment, named exactly `npm`:

- Deployment branches and tags: Selected branches and tags, with one tag rule,
  `v*.*.*`. Only a run for a release tag can then use the environment.
- Required reviewers: add yourself for the first release only (step 4), then
  remove it. A publish needs no approval after that.
- No secrets. Trusted publishing needs none.

### 4. npm, and the first release

npm can't trust a publisher for a package that doesn't exist yet. Its docs
say so for `npm trust`: "The package you're configuring must already exist
on the npm registry"
([npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust)), and the
website's setting lives on the package's own settings page
([trusted publishers](https://docs.npmjs.com/trusted-publishers)). So the first
version, `0.1.0`, is published by hand, from the tarball the Publish workflow
built and checked from the tag. Every version after it is published by the
workflow, through OIDC.

There is a second catch. A new trusted publisher configuration must make its
first successful publish within 2 days, or it expires and has to be deleted
and made again ([trusted publishers](https://docs.npmjs.com/trusted-publishers),
"Trusted publisher configuration expiry"). The hand-made `0.1.0` doesn't count,
so add the trusted publisher shortly before the second release, not straight
after the first.

You need an npm account with two-factor authentication on. The name
`cronbot` was free on the registry on 2026-12-05.

1. With yourself as the `npm` environment's required reviewer (step 3), make
   the first release from `main`:

   ```sh
   scripts/release.sh create:minor -m "First release"
   ```

   Validate, CI and build run. The publish job then waits for your review.

2. Download the tarball build made, and look at it:

   ```sh
   gh run download <run id> -R "$REPO" -n package -D "$TMPDIR/cronbot-0.1.0"
   tar -tzf "$TMPDIR/cronbot-0.1.0/cronbot-0.1.0.tgz"
   ```

3. Publish it by hand. npm asks for a one-time password.

   ```sh
   npm login
   npm publish "$TMPDIR/cronbot-0.1.0/cronbot-0.1.0.tgz" --access public
   ```

   This version has no provenance statement; only a publish from GitHub
   Actions can have one.

4. Approve the waiting publish job (the run's page, Review deployments, `npm`).
   It finds `0.1.0` on npm and publishes nothing, then the release job makes
   the GitHub Release. If the publish job ran before step 3 and failed, re-run
   it once `0.1.0` is on npm: `gh run rerun <run id> --failed -R "$REPO"`.
5. Remove yourself as the `npm` environment's required reviewer.
6. When the next release is ready, add the trusted publisher, then release
   within 2 days. On npmjs.com: the `cronbot` package, Settings, Trusted
   Publisher, GitHub Actions, with:
   - Organization or user, and Repository: the two halves of
     `joshstrange/cronbot`
   - Workflow filename: `publish.yml`
   - Environment name: `npm`

   Or with npm 11.15.0 or later:

   ```sh
   npm trust github cronbot --file publish.yml --repo "$REPO" --env npm --allow-publish
   ```

   npm doesn't check these when you save them; a mistake shows only when the
   publish fails. Every field must match exactly, case included.

7. Release: `scripts/release.sh create -m "..."`. That publish, `0.1.1`, is the
   first through OIDC, and it validates the configuration.
8. Once it has published, turn off token publishing: the package's Settings,
   Publishing access, "Require two-factor authentication and disallow tokens".
   OIDC publishing isn't affected by it.

To check a release: `npm view cronbot@<version>` shows the version, and from
`0.1.1` on, the package's npm page shows its provenance, linking the run and
commit that built it.
