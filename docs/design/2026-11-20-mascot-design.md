# cronbot mascot: favicon and README header

## Intent

cronbot has no favicon, and its README opens with an ASCII robot. The goal is a
small mascot that works as the web UI's favicon and as the image at the top of
the README.

## Goals

- One character, used in both places.
- Readable as a 16px tab icon, on light and dark tab bars.
- Clearly about reminders and scheduling.

## Non-goals

- No mascot inside the web UI itself (header, login page, empty states). That
  can come later.
- No wordmark or logo font. The name stays as plain README text.

## Anti-goals

- **Looking like Foreman.** Foreman's mascot is a rounded-box robot head with
  side ears, a yellow antenna bulb, a dark visor and blue eyes
  (`foreman/docs/mascot.svg`). The first round of mockups, a terminal-screen
  robot, was dropped for being too close to it. cronbot must not use any of
  those features.

## The look (decided from mockups)

- **Character:** a tear-off calendar page with a face.
- **Header band:** UI accent blue `#2b54d6`, the same `--cb-accent` the web UI
  uses in light mode.
- **Binding:** two binder rings on top, darker blue `#1c3897`.
- **Face:** two tall oval eyes and a gentle smile. A deeper smile, a
  filled smile and a hand-drawn 16px version were compared; the original smile
  was chosen.
- **Badge:** a green `#2f9e64` circle with a white check in the bottom-right
  corner, for "it doesn't just remind you. it does it."
- **Outline:** the plain page. Not tilted, no arms or legs, no stacked pages.
- **README header:** layout A. The mascot is centered at about 128px, with
  "cronbot" as a centered heading under it and the existing tagline under that
  in italics. The README then carries on as it does now.

The drawing as approved, on a 64×64 grid:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="cronbot">
  <title>cronbot</title>
  <!-- White outline: invisible on light backgrounds, keeps the dark edge readable on dark ones. -->
  <g fill="#fff" stroke="#fff" stroke-width="7" stroke-linejoin="round">
    <rect x="8" y="12" width="48" height="46" rx="8"/>
    <rect x="18" y="5" width="6" height="13" rx="3"/>
    <rect x="40" y="5" width="6" height="13" rx="3"/>
    <circle cx="51" cy="53" r="8"/>
  </g>
  <g stroke="#18202b" stroke-linecap="round" stroke-linejoin="round">
    <rect x="8" y="12" width="48" height="46" rx="8" fill="#fff" stroke-width="3"/>
    <path d="M8 27V20a8 8 0 0 1 8-8h32a8 8 0 0 1 8 8v7Z" fill="#2b54d6" stroke-width="3"/>
    <rect x="18" y="5" width="6" height="13" rx="3" fill="#1c3897" stroke-width="2.4"/>
    <rect x="40" y="5" width="6" height="13" rx="3" fill="#1c3897" stroke-width="2.4"/>
    <circle cx="51" cy="53" r="8" fill="#2f9e64" stroke-width="2.5"/>
    <path d="M28 45Q32 48.5 36 45" fill="none" stroke-width="2.5"/>
  </g>
  <path d="M47.3 53.2 50 55.8 54.8 50.4" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
  <ellipse cx="25" cy="38" rx="2.6" ry="3.4" fill="#18202b"/>
  <ellipse cx="39" cy="38" rx="2.6" ry="3.4" fill="#18202b"/>
</svg>
```

## Approaches considered (for light and dark backgrounds)

On dark backgrounds the dark outline disappears, so the mascot needs a white
"sticker" outline there.

1. **One SVG with the white outline always on.** Chosen. White on white is
   invisible, so the outline only shows where it is needed. One file serves the
   README in both GitHub themes and the favicon on any tab bar.
2. **Two SVGs switched with GitHub's `<picture>`.** This follows GitHub's theme
   setting exactly, but means two files and clunkier README HTML for a result
   that looks the same as option 1.
3. **One SVG with a `prefers-color-scheme` rule inside it.** Rejected. It
   follows the OS setting, not GitHub's theme setting, so it shows the wrong
   version when the two differ.

## Build

- **The mascot file:** `apps/web/public/favicon.svg`, holding the drawing
  above. It is the only copy, and the README points at it, so there is one
  drawing to maintain. *(Claude's call.)*
- **PNG fallbacks:** generated once from the SVG with `rsvg-convert` and
  committed. They go next to the SVG in `apps/web/public/`:
  - `favicon-32.png` (32×32), for browsers that don't use SVG favicons
  - `apple-touch-icon.png` (180×180)
- **Web UI:** in `apps/web/index.html`, add the icon links. Quasar's
  `publicPath` is `/ui/`, and the server serves `/ui/*` without auth, so the
  links point at `/ui/favicon.svg`, `/ui/favicon-32.png` and
  `/ui/apple-touch-icon.png`. Check the built `dist/spa` output, and the copy
  bundled into `apps/cli/dist/web`, to confirm the files and links come
  through.
- **README:** replace the ASCII-art block at the top with:

  ```html
  <p align="center"><img src="apps/web/public/favicon.svg" width="128" alt="cronbot's mascot: a smiling calendar page with a green check"></p>
  <h1 align="center">cronbot</h1>
  <p align="center"><em>it doesn't just remind you. it does it.</em></p>
  ```

  The rest of the README stays as it is.

## Left to the builder

- **Clipping:** the badge's white outline reaches about half a unit past the
  bottom edge of the 64-unit grid. Nudge the badge or the `viewBox` so nothing
  is cut off, without visibly changing the drawing.
- **Checking the result:** render the favicon at 16px and 32px and the README
  header in light and dark mode, and compare them with the approved mockups
  (kept under `.superpowers/brainstorm/`, which is gitignored).

## Known limitation

The repo has no git remote yet, and `apps/cli/package.json` has no
`repository` field. The README image uses a relative path. That works on
GitHub, but it will show as a broken image on npm until the package points at
a public repository, or until the image switches to an absolute URL. This is
out of scope for now.
