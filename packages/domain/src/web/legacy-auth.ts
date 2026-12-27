// Fastify wrappers for the routes not yet moved to TanStack Start; they go with the last of them (#105).
import type {} from '@fastify/cookie'; // types req.cookies
import type { FastifyReply, FastifyRequest } from 'fastify';
import { COOKIE_ACCESS, COOKIE_CSRF, assertCanRead, assertCanWrite, authenticate, type WebAuth } from './auth';
import { HttpError } from './http';

export type WebRequest = FastifyRequest & { webAuth?: WebAuth };

/** Runs a check; a refusal is sent as the reply, and `reply.sent` stops the route. */
async function guard(reply: FastifyReply, check: () => Promise<void>): Promise<FastifyReply | undefined> {
  try {
    await check();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return reply.code(error.status).send({ error: error.code });
  }
}

async function authenticateFastify(req: WebRequest): Promise<WebAuth> {
  const apiKey = req.headers['x-api-key'];
  return (req.webAuth = await authenticate({
    authorization: req.headers.authorization,
    apiKey: typeof apiKey === 'string' ? apiKey : undefined,
    accessCookie: req.cookies[COOKIE_ACCESS],
  }));
}

export async function requireAuth(req: WebRequest, reply: FastifyReply): Promise<void> {
  await guard(reply, async () => {
    await authenticateFastify(req);
  });
}

export const requireReadHook = (req: FastifyRequest, reply: FastifyReply) =>
  guard(reply, async () => assertCanRead(await authenticateFastify(req)));

export const requireWriteHook = (req: FastifyRequest, reply: FastifyReply) =>
  guard(reply, async () => {
    const header = req.headers['x-csrf-token'];
    assertCanWrite(await authenticateFastify(req), {
      cookie: req.cookies[COOKIE_CSRF],
      header: typeof header === 'string' ? header : undefined,
    });
  });
