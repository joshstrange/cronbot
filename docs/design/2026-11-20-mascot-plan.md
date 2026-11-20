# cronbot mascot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the calendar-page mascot as the web UI's favicon and as the centered header image of the README.

**Architecture:** One SVG, `apps/web/public/favicon.svg`, is the only drawing. Quasar copies `public/` into the build and turns root-relative links in `index.html` into `/ui/...` links. Two PNG fallbacks are generated from the SVG once and committed. The README points at the same SVG.

**Tech Stack:** SVG, Quasar (Vite) static `public/` dir, `rsvg-convert` and `magick` (ImageMagick) for the PNGs, `node:test` for repo-level checks, the existing server tests in `packages/server/test/ui.test.ts`.

**Spec:** `docs/design/2026-11-20-mascot-design.md`

## Global Constraints

- Work on a branch named `mascot`, not on `main`.
- Colours are fixed: header `#2b54d6`, rings `#1c3897`, badge `#2f9e64`, outline and face `#18202b`, page and sticker outline `#fff`.
- The white sticker outline is always on (approach 1). There is no second file and no `prefers-color-scheme` rule.
- Tracked files must pass `test/hygiene.test.ts` (no personal names, no home-directory paths).
- Source `index.html` uses root paths (`/favicon.svg`). Quasar rewrites them to `/ui/favicon.svg` at build time. A probe build confirmed this on 2026-11-20.
- The server-rendered login and confirm pages stay asset-free. `ui.test.ts` already asserts this, so no icon links go there.

## Review Focus

- **Dark backgrounds:** on a dark tab bar and in GitHub dark mode, the white outline must show all the way round, including under the badge. That is the clipping fix in Task 1, plus the visual check in Task 1 Step 6.
- **iOS home screen:** a transparent `apple-touch-icon` shows on black. The PNG must be opaque, with the mascot padded inside the rounded mask. `branding.test.ts` checks it has no alpha channel.
- **Deep client routes:** at `/ui/jobs/abc123` the icon must still load. The links must be root-absolute, never relative. `branding.test.ts` checks every icon `href` starts with `/`.
- **Installed package:** the icons must reach `apps/cli/dist/web`, which is what the daemon actually serves. Covered by Task 2 Step 6.
- **Logged-out visitors:** `/ui/favicon.svg` must load without a session, or the login screen's tab has no icon. Covered by the new server test in Task 2.

---

### Task 1: The mascot artwork and its PNG fallbacks

**Files:**
- Create: `apps/web/public/favicon.svg`
- Create: `apps/web/public/favicon-32.png`
- Create: `apps/web/public/apple-touch-icon.png`
- Create: `test/branding.test.ts`
- Also commit: `docs/design/2026-11-20-mascot-design.md`, `docs/design/2026-11-20-mascot-plan.md`

**Interfaces:**
- Produces: the three files above at those exact paths. Tasks 2 and 3 link to them.
- Produces: `test/branding.test.ts`, with helpers `REPO: string` (the repo root) and `pngInfo(path: string): { width: number; height: number; colorType: number }`, which reads the PNG IHDR chunk (width at byte 16, height at byte 20, both big-endian u32, colour type at byte 25). Tasks 2 and 3 add tests to this file.

- [ ] **Step 1: Write the failing tests** in `test/branding.test.ts`, in the same style as `test/hygiene.test.ts`:
  - `the mascot SVG has a square viewBox`: the file exists, and its `viewBox` attribute is `-0.5 -0.5 65 65`.
  - `favicon-32.png is 32×32`: `pngInfo` returns width 32 and height 32.
  - `apple-touch-icon.png is 180×180 and opaque`: width 180, height 180, and `colorType` is neither 4 nor 6 (the two PNG types with alpha).

- [ ] **Step 2: Run them to see them fail**

  Run: `node --import tsx --test test/branding.test.ts`
  Expected: 3 failures, with ENOENT for the missing files.

- [ ] **Step 3: Create `apps/web/public/favicon.svg`**

  Copy it from the spec's "The drawing as approved" block, with one change. Set the root `viewBox` to `-0.5 -0.5 65 65`. That gives the badge's white outline room at the bottom edge and scales the drawing by about 1.5%, which you can't see. Keep `role="img"`, `aria-label="cronbot"` and the `<title>`.

- [ ] **Step 4: Generate the PNGs** from the repo root:

  ```bash
  rsvg-convert -w 32 -h 32 apps/web/public/favicon.svg -o apps/web/public/favicon-32.png
  rsvg-convert -w 136 -h 136 apps/web/public/favicon.svg \
    | magick - -background '#ffffff' -gravity center -extent 180x180 -alpha remove -alpha off apps/web/public/apple-touch-icon.png
  ```

  The touch icon is drawn at 136px inside 180px, so iOS's rounded-corner mask doesn't clip the rings or the badge.

- [ ] **Step 5: Run the tests to see them pass**

  Run: `node --import tsx --test test/branding.test.ts test/hygiene.test.ts`
  Expected: all pass.

- [ ] **Step 6: Look at it**

  Render the SVG at 256px on `#0f1318`, and look at both PNGs:

  ```bash
  rsvg-convert -w 256 -h 256 -b '#0f1318' apps/web/public/favicon.svg -o "$TMPDIR/mascot-dark.png"
  ```

  Expected: the white outline runs unbroken round the page, rings and badge, with nothing cut off at any edge. The face, rings and badge match the spec. The touch icon is the mascot centered on white.

- [ ] **Step 7: Commit**

  ```bash
  git add apps/web/public test/branding.test.ts docs/design/2026-11-20-mascot-design.md docs/design/2026-11-20-mascot-plan.md
  git commit -m "feat: add the cronbot mascot artwork and its PNG fallbacks"
  ```

### Task 2: Favicon in the web UI

**Files:**
- Modify: `apps/web/index.html` (the `<head>`)
- Modify: `test/branding.test.ts`
- Modify: `packages/server/test/ui.test.ts` (the `webDir()` fixture at about line 42, plus one new test near `'/ui/ serves index.html without authentication'`)

**Interfaces:**
- Consumes: `apps/web/public/favicon.svg`, `favicon-32.png` and `apple-touch-icon.png` from Task 1, and `REPO` from `test/branding.test.ts`.

- [ ] **Step 1: Write the failing tests**
  - In `test/branding.test.ts`, add `index.html links the icons by root path`. It reads `apps/web/index.html` and asserts that it contains, in this order:
    - `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />`
    - `<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />`
    - `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`

    It also asserts that every `href` on an icon link starts with `/`.
  - In `ui.test.ts`, make `webDir()` also write `favicon.svg`, with the content `'<svg xmlns="http://www.w3.org/2000/svg"/>'`, at the top of `dir`. Then add the test `a top-level icon in the web dir is served without authentication`. It sends `GET ${LOOPBACK}/ui/favicon.svg` with no cookie and no token, and expects status 200, a `Content-Type` matching `/^image\/svg\+xml/`, and the same body.

- [ ] **Step 2: Run them**

  Run: `node --import tsx --test test/branding.test.ts`, then `npm test -w @cronbot/server`.
  Expected: the `index.html` test fails. The server test may already pass, because `serveStatic` already serves top-level files. In that case it stays as a guard. Note which happened.

- [ ] **Step 3: Add the three `<link>` lines** to `apps/web/index.html`, straight after `<title>cronbot</title>`, exactly as asserted above.

- [ ] **Step 4: Run the tests to see them pass**

  Run: the same two commands as Step 2.
  Expected: all pass, including the existing `'a missing asset is 404'`. That test still expects `/ui/favicon.ico` to be 404, which is correct: no `.ico` is shipped.

- [ ] **Step 5: Build the web app and check the output**

  Run: `npm run build:web`
  Expected:
  - `apps/web/dist/spa/` contains `favicon.svg`, `favicon-32.png` and `apple-touch-icon.png`.
  - `apps/web/dist/spa/index.html` contains `href=/ui/favicon.svg`, `href=/ui/favicon-32.png` and `href=/ui/apple-touch-icon.png`. The minifier drops the quotes.

- [ ] **Step 6: Check the copy the daemon serves**

  Run: `npm run build:publish -w cronbot`
  Expected: `apps/cli/dist/web/favicon.svg` exists, and `apps/cli/dist/web/index.html` has the `/ui/` icon links.

- [ ] **Step 7: Commit**

  ```bash
  git add apps/web/index.html test/branding.test.ts packages/server/test/ui.test.ts
  git commit -m "feat(web): use the mascot as the favicon"
  ```

### Task 3: README header

**Files:**
- Modify: `README.md` (the first block: the `# cronbot` line and the fenced ASCII robot, up to the paragraph that starts `**cronbot schedules AI coding agents.**`)
- Modify: `test/branding.test.ts`

**Interfaces:**
- Consumes: `apps/web/public/favicon.svg` from Task 1, and `REPO` from `test/branding.test.ts`.

- [ ] **Step 1: Write the failing test** `the README opens with the mascot header`, in `test/branding.test.ts`. It asserts that the first three non-empty lines of `README.md` are exactly:

  ```html
  <p align="center"><img src="apps/web/public/favicon.svg" width="128" alt="cronbot's mascot: a smiling calendar page with a green check"></p>
  <h1 align="center">cronbot</h1>
  <p align="center"><em>it doesn't just remind you. it does it.</em></p>
  ```

  It also asserts that the `src` file exists under `REPO`, and that `README.md` no longer contains `[ o o ]`.

- [ ] **Step 2: Run it to see it fail**

  Run: `node --import tsx --test test/branding.test.ts`
  Expected: that test fails, because line 1 is `# cronbot`.

- [ ] **Step 3: Replace the old header** with those three lines, followed by one blank line. Everything from `**cronbot schedules AI coding agents.**` onwards stays exactly as it is.

- [ ] **Step 4: Run the full suite**

  Run: `npm test && npm run lint`
  Expected: all pass, including `hygiene.test.ts` and `boundaries.test.ts`.

- [ ] **Step 5: Look at it**

  Open `README.md` in a GitHub-style Markdown preview, in light and in dark mode. Expected: it matches mockup A. The mascot is centered at 128px over a centered "cronbot" heading and the italic tagline, and in dark mode the white outline shows.

- [ ] **Step 6: Commit**

  ```bash
  git add README.md test/branding.test.ts
  git commit -m "docs: open the README with the mascot header"
  ```
