import { env } from '@new-reminder/domain/config/env';
import { cutOverAdminSessions } from '@new-reminder/domain/db/database';
import { accountsConfig } from '@new-reminder/domain/web/accounts-oidc';
import { loginRedirect } from '@new-reminder/domain/web/sso-navigation';
import { assertWebSecrets } from '@new-reminder/domain/web/auth';
import { HttpError, withHttpPolicy } from '@new-reminder/domain/web/http';
import { globalRateLimit } from '@new-reminder/domain/web/rate-limit';
import type { HttpHandler } from './http-handler';
import { dashboardDir, loadStaticFiles } from './static';

/** The TanStack Start server entry: built by apps/web, or loaded from source by the tests. */
export type StartServer = {
  fetch(request: Request, options: { context: { peerAddress: string } }): Response | Promise<Response>;
};

const SERVER_PATHS = new Set(['/livez', '/readyz', '/health', '/metrics', '/wa/status', '/auth/sso/start', '/auth/sso/logout']);

function isDecodable(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

/** All the HTTP the `web` and `all` roles serve: API and health from Start, the rest is the dashboard. */
export async function createWebHandler(start: StartServer): Promise<HttpHandler> {
  assertWebSecrets();
  const files = loadStaticFiles(dashboardDir());
  if (env.ACCOUNTS_SSO_ENABLED) {
    accountsConfig();
    await cutOverAdminSessions();
  }

  return async (request, client) => {
    const { pathname } = new URL(request.url);
    const policy = { peerAddress: client.address, rateLimit: globalRateLimit };
    if (pathname.startsWith('/api/') || SERVER_PATHS.has(pathname)) {
      if (!isDecodable(pathname)) {
        // Start would refuse it before any route, so without the policy.
        return withHttpPolicy(request, { ...policy, route: 'unmatched' }, async () => {
          throw new HttpError(400, 'bad_request');
        });
      }
      if (pathname.endsWith('%20')) {
        // Start drops the trailing space, so DELETE /reminders/a%20 would delete reminder `a`.
        return withHttpPolicy(request, { ...policy, route: 'unmatched' }, async () => {
          throw new HttpError(404, 'not_found');
        });
      }
      // Start abandons a handler when the client disconnects, halfway through its work.
      // Shadowed on this object: in Bun 1.4.5 a copied Request hangs when it cancels a chunked body.
      Object.defineProperty(request, 'signal', { value: new AbortController().signal });
      return start.fetch(request, { context: { peerAddress: client.address } });
    }
    const file = files.file(request);
    return withHttpPolicy(
      request,
      { ...policy, route: file ? '/*' : 'unmatched' },
      async () => {
        if (pathname === '/login') {
          const response = await loginRedirect(request);
          if (response) return response;
        }
        return file ?? files.shell();
      },
    );
  };
}
