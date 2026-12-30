import { expect, test } from 'vitest';
import { getRouter } from '../../apps/web/src/router';
import { access, notFound } from '../../apps/web/src/server/access';

/** The only routes that answer a caller who presents nothing. Adding one is a security decision. */
const PUBLIC = [
  'GET /api/v1/auth/sso/callback',
  'GET /api/v1/auth/sso/status',
  'GET /auth/sso/logout',
  'GET /auth/sso/start',
  'GET /health',
  'GET /livez',
  'GET /readyz',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/refresh',
];

type Handler = { middleware?: readonly unknown[] } | ((...args: never) => unknown);
type ServerOptions = {
  middleware?: unknown;
  handlers?: Record<string, Handler> | ((tools: { createHandlers: (h: unknown) => unknown }) => Record<string, Handler>);
};

/** Every server route from the route tree: nothing can be served without appearing here. */
const routes = Object.values(getRouter().routesById).flatMap((route) => {
  const { handlers } = (route.options as { server?: ServerOptions }).server ?? {};
  if (!handlers) return [];
  const byMethod = typeof handlers === 'function' ? handlers({ createHandlers: (h) => h }) : handlers;
  return [{ path: route.fullPath as string, byMethod }];
});

const named = new Map<unknown, string>(Object.entries(access).map(([name, middleware]) => [middleware, name]));
const handlers = routes.flatMap(({ path, byMethod }) =>
  Object.entries(byMethod)
    .filter(([method]) => method !== 'ANY')
    .map(([method, handler]) => ({
      name: `${method} ${path}`,
      rules: ('middleware' in handler ? (handler.middleware ?? []) : []).flatMap((m) => named.get(m) ?? []),
    })),
);

test('the route tree is read', () => {
  expect(handlers.map(({ name }) => name)).toContain('GET /api/v1/auth/me');
});

test('every API handler names exactly one access rule', () => {
  expect(handlers.filter(({ rules }) => rules.length !== 1)).toEqual([]);
});

test('only the listed routes are public', () => {
  const open = handlers.filter(({ rules }) => rules.some((rule) => ['public', 'login', 'probe'].includes(rule)));
  expect(open.map(({ name }) => name).sort()).toEqual(PUBLIC);
});

test('a handler that changes something checks CSRF or is public', () => {
  const unguarded = handlers.filter(
    ({ name, rules }) =>
      !/^(GET|HEAD) /.test(name) && !PUBLIC.includes(name) && !rules.some((rule) => ['write', 'adminWrite'].includes(rule)),
  );
  expect(unguarded).toEqual([]);
});

test('every API path answers an unknown method with 404', () => {
  expect(routes.filter(({ byMethod }) => byMethod.ANY !== notFound).map(({ path }) => path)).toEqual([]);
});
