import {
  assertHealthToken,
  healthResponse,
  liveResponse,
  metricsResponse,
  readyResponse,
  waBotDisconnectResponse,
  waBotReconnectResponse,
  waQrResponse,
  waStatusResponse,
} from '@new-reminder/domain/web/health';
import { HttpError, errorResponse } from '@new-reminder/domain/web/http';
import type { HttpHandler } from './http-handler';

const PUBLIC: Record<string, (req: Request) => Promise<Response> | Response> = {
  '/livez': () => liveResponse(),
  '/readyz': () => readyResponse(),
  '/health': () => healthResponse(),
};
const WITH_TOKEN: Record<string, (req: Request) => Promise<Response> | Response> = {
  '/metrics': () => metricsResponse(),
  '/wa/status': (req) => waStatusResponse(req),
};

const BOT_ACTION_RE = /^\/wa\/bots\/([^/]+)\/(reconnect|disconnect)$/;

/** All the HTTP the `scheduler` and `worker` roles serve; they never load the Start bundle. */
export function createHealthHandler({ ownsWhatsapp }: { ownsWhatsapp: boolean }): HttpHandler {
  // The QR and pairing code are credentials: only the process that owns the session has them.
  const withToken = new Map(
    Object.entries({ ...WITH_TOKEN, ...(ownsWhatsapp && { '/wa/qr': (req: Request) => waQrResponse(req) }) }),
  );
  const open = new Map(Object.entries(PUBLIC));
  return async (request) => {
    try {
      const { pathname } = new URL(request.url);

      if (ownsWhatsapp && request.method === 'POST') {
        const match = BOT_ACTION_RE.exec(pathname);
        if (match) {
          assertHealthToken(request);
          const botId = decodeURIComponent(match[1]!);
          const action = match[2]!;
          return action === 'reconnect'
            ? await waBotReconnectResponse(botId)
            : await waBotDisconnectResponse(botId);
        }
      }

      const respond = open.get(pathname) ?? withToken.get(pathname);
      if (!respond || !['GET', 'HEAD'].includes(request.method)) throw new HttpError(404, 'not_found');
      if (withToken.has(pathname)) assertHealthToken(request);
      return await respond(request);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
