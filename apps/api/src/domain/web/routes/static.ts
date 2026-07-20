import path from 'node:path';
import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import staticFiles from '@fastify/static';
import { env } from '../../config/env';

function dashboardDir(): string {
  const d = env.WEB_DASHBOARD_STATIC_DIR.trim();
  if (d) return path.resolve(d);
  return path.join(process.cwd(), 'dashboard', 'dist');
}

/** Avoid stale SPA shell after deploy; hashed `/assets/*` can stay long-cache. */
function setDashboardStaticHeaders(res: { setHeader: (name: string, value: string) => void }, filePath: string): void {
  const base = path.basename(filePath);
  const inAssets = filePath.includes(`${path.sep}assets${path.sep}`);
  if (base === 'index.html' || (base.endsWith('.html') && !inAssets)) {
    res.setHeader('Cache-Control', 'no-cache');
  } else if (inAssets) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}

export async function registerStaticRoutes(app: FastifyInstance): Promise<void> {
  const dist = dashboardDir();
  if (fs.existsSync(dist)) {
    await app.register(staticFiles, {
      root: dist,
      prefix: '/',
      decorateReply: false,
      setHeaders: setDashboardStaticHeaders,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        reply.code(404).send({ error: 'not_found' });
        return;
      }
      const index = path.join(dist, 'index.html');
      if (fs.existsSync(index)) {
        reply.header('Cache-Control', 'no-cache').type('text/html').send(fs.readFileSync(index, 'utf8'));
      } else reply.code(404).send('Dashboard build missing');
    });
  } else {
    app.get('/', async (_req, reply) => {
      reply
        .type('text/html')
        .send(
          '<html><body><h1>new-reminder web</h1><p>Run <code>npm run build:dashboard</code> or set WEB_DASHBOARD_STATIC_DIR.</p></body></html>',
        );
    });
  }
}
