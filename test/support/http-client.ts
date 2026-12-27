// Server-independent replacement for Fastify's `app.inject()`: same call shape,
// but it talks to any `Request -> Response` handler, so the tests do not depend
// on the framework that answers (#97).

import type { HttpHandler } from '../../apps/server/src/http-handler';

export type { HttpHandler };

export type InjectOptions = {
  method?: string;
  url: string;
  headers?: Record<string, string | undefined>;
  cookies?: Record<string, string>;
  /** Strings are sent as they are; anything else is sent as JSON. */
  payload?: unknown;
  remoteAddress?: string;
  /** Aborts when the client disconnects. */
  signal?: AbortSignal;
};

export type InjectResponse = {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json(): any;
};

export type Inject = (options: InjectOptions) => Promise<InjectResponse>;

export function createInject(handler: HttpHandler): Inject {
  return async ({ method = 'GET', url, headers = {}, cookies, payload, remoteAddress = '127.0.0.1', signal }) => {
    const sent = new Headers();
    for (const [name, value] of Object.entries(headers)) {
      if (value !== undefined) sent.set(name, value);
    }
    if (cookies) {
      sent.set('cookie', Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '));
    }
    let body: Uint8Array<ArrayBuffer> | undefined;
    if (payload !== undefined) {
      const isText = typeof payload === 'string';
      // Bytes, not a string: `Request` would add a text/plain content type of its own.
      body = new TextEncoder().encode(isText ? payload : JSON.stringify(payload));
      if (!isText && !sent.has('content-type')) sent.set('content-type', 'application/json');
      sent.set('content-length', String(body.byteLength)); // a client always sends it
    }

    const response = await handler(new Request(new URL(url, 'http://localhost'), { method, headers: sent, body, signal }), {
      address: remoteAddress,
    });

    const received: InjectResponse['headers'] = Object.fromEntries(response.headers);
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length > 0) received['set-cookie'] = setCookie;
    const text = await response.text();
    return { statusCode: response.status, headers: received, body: text, json: () => JSON.parse(text) };
  };
}
