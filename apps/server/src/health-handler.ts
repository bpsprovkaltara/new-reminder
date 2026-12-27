import {
  assertHealthToken,
  healthResponse,
  liveResponse,
  metricsResponse,
  readyResponse,
  waQrResponse,
  waStatusResponse,
} from '@new-reminder/domain/web/health';
import { HttpError, errorResponse } from '@new-reminder/domain/web/http';
import type { HttpHandler } from './http-handler';

const PUBLIC = { '/livez': liveResponse, '/readyz': readyResponse, '/health': healthResponse };
const WITH_TOKEN = { '/metrics': metricsResponse, '/wa/status': waStatusResponse };

/** All the HTTP the `scheduler` and `worker` roles serve; they never load the Start bundle. */
export function createHealthHandler({ ownsWhatsapp }: { ownsWhatsapp: boolean }): HttpHandler {
  // The QR and pairing code are credentials: only the process that owns the session has them.
  const withToken = new Map(Object.entries({ ...WITH_TOKEN, ...(ownsWhatsapp && { '/wa/qr': waQrResponse }) }));
  const open = new Map(Object.entries(PUBLIC));
  return async (request) => {
    try {
      const { pathname } = new URL(request.url);
      const respond = open.get(pathname) ?? withToken.get(pathname);
      if (!respond || !['GET', 'HEAD'].includes(request.method)) throw new HttpError(404, 'not_found');
      if (withToken.has(pathname)) assertHealthToken(request);
      return await respond();
    } catch (error) {
      return errorResponse(error);
    }
  };
}
