import { readBodyBytes } from '@new-reminder/domain/web/body';
import { BODY_LIMIT_BYTES } from '@new-reminder/domain/web/http';
import { buildLegacyApi } from '@new-reminder/domain/web/legacy-api';
import type { HttpHandler } from './http-handler';

/**
 * Serves the API routes that are still on Fastify, so the app stays whole while
 * they move to TanStack Start (#97). Deleted with the last of them (#105).
 */
export async function createLegacyBridge(): Promise<{ handle: HttpHandler; close(): Promise<void> }> {
  const app = await buildLegacyApi();
  await app.ready();
  return {
    close: () => app.close(),
    async handle(request, { address }) {
      const { pathname, search } = new URL(request.url);
      const body = await readBodyBytes(request);
      const headers = Object.fromEntries(request.headers);
      // Truncated just past the limit: the real length would not match the bytes.
      if (body.byteLength > BODY_LIMIT_BYTES) delete headers['content-length'];
      const res = await app.inject({
        method: request.method as 'GET',
        url: pathname + search,
        headers,
        // Only a request that has a body may carry Content-Length, as on the wire.
        payload: request.body ? Buffer.from(body) : undefined,
        remoteAddress: address,
      });
      const received = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        // The server that answers sets its own framing headers.
        if (['connection', 'content-length', 'date', 'transfer-encoding'].includes(name)) continue;
        for (const item of [value].flat()) if (item !== undefined) received.append(name, String(item));
      }
      const hasNoBody = request.method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304;
      return new Response(hasNoBody ? null : new Uint8Array(res.rawPayload), {
        status: res.statusCode,
        headers: received,
      });
    },
  };
}
