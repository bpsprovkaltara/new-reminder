import fs from 'node:fs';
import path from 'node:path';
import { env } from '@new-reminder/domain/config/env';

export function dashboardDir(): string {
  const configured = env.WEB_DASHBOARD_STATIC_DIR.trim();
  if (configured) return path.resolve(configured);
  // cwd is the repo root locally and `WORKDIR /app` in the container; root
  // `bun run dev` runs from `apps/server`, so also try the sibling `apps/web`.
  const candidates = [
    path.join(process.cwd(), 'apps', 'web', 'dist', 'client'),
    path.join(process.cwd(), '..', 'web', 'dist', 'client'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0]!;
}

export type StaticFiles = {
  /** The file at this exact path, or undefined. */
  file(request: Request): Response | undefined;
  /** The dashboard, for any path it routes itself. */
  shell(): Response;
};

/** Reads the build once at boot: requests can only reach files that were listed then. */
export function loadStaticFiles(dir: string): StaticFiles {
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : [];
  const files = new Map(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const absolute = path.join(entry.parentPath, entry.name);
        const relative = path.relative(dir, absolute).split(path.sep).join('/');
        const { size, mtimeMs } = fs.statSync(absolute);
        const cacheControl = relative.startsWith('assets/')
          ? 'public, max-age=31536000, immutable' // hashed name
          : relative.endsWith('.html')
            ? 'no-cache' // no stale dashboard after a deploy
            : 'public, max-age=0';
        const etag = `W/"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
        // Encoded the way a request path is.
        return [new URL(`/${relative}`, 'http://localhost').pathname, { absolute, cacheControl, etag }] as const;
      }),
  );
  const shellFile = files.get('/_shell.html') ?? files.get('/index.html');
  const shellHtml = shellFile && fs.readFileSync(shellFile.absolute, 'utf8');

  return {
    file(request) {
      const found = files.get(new URL(request.url).pathname);
      if (!found || !['GET', 'HEAD'].includes(request.method)) return undefined;
      const headers = { 'cache-control': found.cacheControl, etag: found.etag };
      if (request.headers.get('if-none-match') === found.etag) return new Response(null, { status: 304, headers });
      return new Response(Bun.file(found.absolute), { headers });
    },
    shell() {
      if (shellHtml === undefined) return new Response('Dashboard build missing', { status: 404 });
      return new Response(shellHtml, { headers: { 'cache-control': 'no-cache', 'content-type': 'text/html' } });
    },
  };
}
