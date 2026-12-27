import { env } from '../config/env';
import { logger } from '../logger';
import { metrics } from '../metrics';
import { createClientIpResolver } from './client-ip';
import { countRequest, type RateLimit } from './rate-limit';

export const BODY_LIMIT_BYTES = 1_048_576;

/** An answer the client may see: the body is exactly `{ error: <code>, ...details }`. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { ...init, headers });
}

/** Unknown errors are logged here and answered without their message or stack. */
export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) return jsonResponse({ error: error.code, ...error.details }, { status: error.status });
  logger.error({ layer: 'web', err: error }, '[web] unhandled error');
  return jsonResponse({ error: 'internal_error' }, { status: 500 });
}

const HEALTH_PATHS = new Set(['/metrics', '/livez', '/readyz', '/health']);

function securityHeaders(pathname: string): Record<string, string> {
  // API and health responses are pure data: deny-all CSP. The dashboard needs its
  // own audited policy; until then it gets the framing protection only.
  const isData = pathname.startsWith('/api/') || HEALTH_PATHS.has(pathname);
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'content-security-policy': isData ? "default-src 'none'; frame-ancestors 'none'" : "frame-ancestors 'none'",
    ...(env.WEB_COOKIE_SECURE && { 'strict-transport-security': 'max-age=31536000; includeSubDomains' }),
  };
}

const resolveClientIp = createClientIpResolver(env.WEB_TRUST_PROXY);

export type HttpPolicy = {
  /** Socket peer address: from the server, never from a header the client controls. */
  peerAddress: string;
  /** Null for the probes an orchestrator calls. */
  rateLimit: RateLimit | null;
  /** Metric label: the route template or `unmatched`, never the raw path (it can carry a phone number). */
  route: string;
};

/** What every response of the web role gets, errors included: rate limit, body limit, error body, security headers, metric. */
export async function withHttpPolicy(
  request: Request,
  { peerAddress, rateLimit, route }: HttpPolicy,
  handle: () => Promise<Response>,
): Promise<Response> {
  let response: Response;
  let limitHeaders: Record<string, string> = {};
  try {
    if (rateLimit) {
      const usage = await countRequest(rateLimit, resolveClientIp(peerAddress, request.headers.get('x-forwarded-for')));
      limitHeaders = usage.headers;
      if (usage.exceeded) throw new HttpError(429, 'rate_limited');
    }
    // Here and not only where a body is read: some routes ignore theirs.
    if (Number(request.headers.get('content-length')) > BODY_LIMIT_BYTES) throw new HttpError(413, 'payload_too_large');
    response = await handle();
  } catch (error) {
    response = errorResponse(error);
  }
  const headers = { ...limitHeaders, ...securityHeaders(new URL(request.url).pathname) };
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  metrics.webHttpRequests.inc({ method: request.method, route: route.slice(0, 80), status: String(response.status) });
  return response;
}
