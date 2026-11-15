// The shared styles in app.scss and the rules they replaced: checks on the stylesheet text, since
// jsdom computes no layout or colour.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as format from '../../src/format';
import * as outcomes from '../../src/outcomes';

/** apps/web/src, from this file. */
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const src = (path: string) => readFileSync(resolve(SRC, path), 'utf8');
const scss = src('css/app.scss');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  return m[1] as string;
}

/** A token's light value from :root. */
function token(name: string): string {
  const m = new RegExp(`--cb-${name}:\\s*(#[0-9a-f]{6});`).exec(rule(scss, ':root'));
  if (!m) throw new Error(`no token ${name}`);
  return m[1] as string;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function luminance([r, g, b]: number[]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}
function contrast(a: number[], b: number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** color-mix(in srgb, a p%, b). */
const mix = (a: number[], b: number[], p: number) => a.map((c, i) => c * p + b[i]! * (1 - p));

describe('theme', () => {
  it('native controls follow the theme: light on :root, dark under body--dark', () => {
    expect(rule(scss, ':root')).toMatch(/color-scheme:\s*light;/);
    expect(rule(scss, 'body.body--dark')).toMatch(/color-scheme:\s*dark;/);
  });

  it('the waiting badge clears 4.5:1 for its white text in light mode', () => {
    const layout = src('layouts/MainLayout.vue');
    const badge = rule(layout, '.nav-badge');
    const m =
      /background:\s*color-mix\(in srgb, var\(--cb-attention\) (\d+)%, var\(--cb-text\)\)/.exec(
        badge,
      );
    expect(m).not.toBeNull();
    const fill = mix(rgb(token('attention')), rgb(token('text')), Number(m![1]) / 100);
    // --cb-on-accent is the surface (white) in light mode.
    expect(contrast(fill, rgb(token('surface')))).toBeGreaterThanOrEqual(4.5);
    // The plain attention colour would not.
    expect(contrast(rgb(token('attention')), rgb(token('surface')))).toBeLessThan(4.5);
  });

  it('shared buttons, dialog actions and lifted fields are 44 px targets', () => {
    expect(rule(scss, '.cb-btn.q-btn')).toMatch(/min-height:\s*44px/);
    expect(rule(scss, '.cb-dialog__actions .q-btn')).toMatch(/min-height:\s*44px/);
    expect(scss).toMatch(
      /\.cb-field-44 \.q-field__control,\s*\.cb-field-44 \.q-field__marginal\s*\{[^}]*height:\s*44px/,
    );
    const copy = rule(src('components/ui/RunRow.vue'), '.run-row__copy');
    expect(copy).toMatch(/min-width:\s*44px/);
    expect(copy).toMatch(/min-height:\s*44px/);
  });

  it('a destructive button is danger, with hover and focus states', () => {
    expect(rule(scss, '.cb-btn-danger.q-btn')).toMatch(/background:\s*var\(--cb-danger\)/);
    expect(rule(scss, '.cb-btn-danger.q-btn:hover')).toMatch(/background:/);
    expect(rule(scss, '.cb-btn-danger.q-btn:focus-visible')).toMatch(/outline:/);
  });

  it('dialogs, callouts, chips and segmented controls are styled once, in app.scss', () => {
    for (const s of ['.cb-dialog', '.cb-dialog__title', '.cb-callout', '.cb-toggle-chip']) {
      expect(() => rule(scss, s)).not.toThrow();
    }
    const copies: Array<[string, RegExp]> = [
      ['components/SnoozeDialog.vue', /\.cb-dialog__(head|title|body|actions)\s*\{/],
      [
        'pages/JobPage.vue',
        /\.confirm-dialog__|\.is-danger-fill|\.job-page__error \{[^}]*background/,
      ],
      ['pages/JobFormPage.vue', /\n\.callout\b|\.repeat-toggle/],
      ['components/NextRunsPreview.vue', /\n\.callout\b/],
      ['pages/CalendarPage.vue', /\.segmented|\.calendar__retry/],
      ['pages/ActivityPage.vue', /\.filter-chip|\.activity__banner/],
      ['components/PresetChips.vue', /\.preset-chip\s*\{/],
      ['pages/UpcomingPage.vue', /\.upcoming__error \{[^}]*background/],
    ];
    for (const [file, pattern] of copies) expect(src(file), file).not.toMatch(pattern);
    // Quasar's stock plugin dialog is gone from Settings.
    expect(src('pages/SettingsPage.vue')).not.toMatch(/Dialog\.create/);
  });

  it('dead code from before the makeover is gone', () => {
    expect(existsSync(resolve(SRC, 'components/OutcomeChip.vue'))).toBe(
      false,
    );
    expect(Object.keys(outcomes)).toEqual(['STATUS']);
    expect(Object.keys(format)).not.toContain('kindIcon');
  });
});
