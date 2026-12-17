import path from 'node:path';
import fs from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import staticFiles from '@fastify/static';
import { env } from '../../config/env';

export function dashboardDir(): string {
  const d = env.WEB_DASHBOARD_STATIC_DIR.trim();
  if (d) return path.resolve(d);
  // cwd is the repo root locally and `WORKDIR /app` in the container; root
  // `bun run dev` runs from `apps/api`, so also try the sibling `apps/web`.
  const candidates = [
    path.join(process.cwd(), 'apps', 'web', '.output', 'public'),
    path.join(process.cwd(), '..', 'web', '.output', 'public'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

/** Avoid stale SPA shell after deploy; hashed `/assets/*` can stay long-cache. */
function setDashboardStaticHeaders(
  reply: FastifyReply,
  filePath: string,
): void {
  const base = path.basename(filePath);
  const inAssets = filePath.includes(`${path.sep}assets${path.sep}`);
  if (base.endsWith('.html') && !inAssets) {
    reply.header('Cache-Control', 'no-cache');
  } else if (inAssets) {
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
  }
}

export async function registerStaticRoutes(
  app: FastifyInstance,
): Promise<void> {
  const dist = dashboardDir();
  if (fs.existsSync(dist)) {
    await app.register(staticFiles, {
      root: dist,
      prefix: '/',
      decorateReply: false,
      setHeaders: setDashboardStaticHeaders,
    });
    // TanStack Start's SPA mode prerenders the app shell to `_shell.html`
    // (not `index.html`) — see vite.config.ts `spa: { enabled: true }`.
    // Fall back to `index.html` for any other static build dropped in via
    // WEB_DASHBOARD_STATIC_DIR. Read once at boot — this used to be a
    // `readFileSync` on every SPA-fallback request.
    const shellPath = [
      path.join(dist, '_shell.html'),
      path.join(dist, 'index.html'),
    ].find((p) => fs.existsSync(p));
    const shellHtml = shellPath
      ? fs.readFileSync(shellPath, 'utf8')
      : undefined;
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        reply.code(404).send({ error: 'not_found' });
        return;
      }
      if (shellHtml !== undefined) {
        reply
          .header('Cache-Control', 'no-cache')
          .type('text/html')
          .send(shellHtml);
      } else {
        reply.code(404).send('Dashboard build missing');
      }
    });
  } else {
    app.get('/', async (_req, reply) => {
      reply
        .type('text/html')
        .send(
          '<html><body><h1>new-reminder web</h1><p>Run <code>npm run build -w web</code> or set WEB_DASHBOARD_STATIC_DIR.</p></body></html>',
        );
    });
  }
}
