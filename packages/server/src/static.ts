import { join, resolve, sep } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, Hono } from 'hono';

const NOT_BUILT_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>cronbot</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem">
<p>The web UI isn't built. Run npm run build:web in the cronbot repo, or install a published cronbot.</p>
</body>
</html>
`;

/** Vite's hashed output: a changed file gets a new name, so it can be cached for good. */
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** index.html names the current hashed assets, so it is always revalidated. */
const NO_CACHE = 'no-cache';

/**
 * Whether a `/ui/...` path tries to leave the web dir: a `.` or `..` segment,
 * a backslash or a NUL once fully decoded (`%2f` included), or encoding that
 * does not decode at all.
 */
function escapes(path: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return true;
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return true;
  return decoded.split('/').some((segment) => segment === '.' || segment === '..');
}

/** The last path segment has a file extension: a request for a file, not a client route. */
function hasExtension(path: string): boolean {
  const last = path.slice(path.lastIndexOf('/') + 1);
  return /\.[^.]+$/.test(last);
}

/**
 * The web UI (spec §4.1): `/` and `/ui` redirect to `/ui/`, and `/ui/*`
 * serves the built app from `webDir`. A path with no extension that is not a
 * file is a client-side route and gets `index.html`; a missing file with one
 * is 404. Without a `webDir` (a checkout that never ran the web build) every
 * `/ui/*` page says how to build it, and the API is unaffected.
 *
 * Register after every other `/ui/*` route: this one answers anything left.
 */
export function staticRoutes(app: Hono, webDir: string | null | undefined): void {
  const toUi = (c: Context): Response => c.redirect('/ui/', 302);
  app.get('/', toUi);
  app.get('/ui', toUi);

  if (!webDir) {
    app.get('/ui/*', (c) => c.html(NOT_BUILT_PAGE, 200));
    return;
  }

  const root = resolve(webDir);
  const index = join(root, 'index.html');
  const assets = join(root, 'assets') + sep;
  // serveStatic builds its Response before onFound runs, so a header set
  // there is lost; note the file instead and label the finished response.
  const served = new WeakMap<Context, string>();
  const note = (path: string, c: Context): void => void served.set(c, path);

  app.get('/ui/*', async (c, next) => {
    if (escapes(c.req.path)) return c.notFound();
    await next();
    const file = served.get(c);
    if (file === index) c.header('Cache-Control', NO_CACHE);
    else if (file?.startsWith(assets)) c.header('Cache-Control', IMMUTABLE);
  });
  app.get(
    '/ui/*',
    serveStatic({
      root,
      rewriteRequestPath: (path) => path.slice('/ui'.length) || '/',
      onFound: note,
    }),
  );
  app.get(
    '/ui/*',
    async (c, next) => {
      if (hasExtension(c.req.path)) return c.notFound();
      return next();
    },
    serveStatic({ path: index, onFound: note }),
  );
}
