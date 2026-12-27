import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import assert from 'node:assert/strict';

// Each named access rule, on a route whose handler is replaced here: a rule must hold before the first
// route that uses it moves to TanStack Start (#101).
import { Route } from '../../apps/web/src/routes/api/v1/auth/logout';
import { access } from '../../apps/web/src/server/access';
import { readJsonBody } from '../../src/web/body';
import { jsonResponse } from '../../src/web/http';
import { assertApiError, createCredentials, startWebApp, type Credentials, type WebApp } from './support/web-app';

type Rule = 'signedIn' | 'read' | 'write' | 'adminRead' | 'adminWrite';

let rule: Rule;
let ran: boolean;
(Route.options as { server: unknown }).server = {
  handlers: () => ({
    POST: {
      middleware: [access[rule]],
      handler: async ({ request, context }: { request: Request; context: object }) => {
        ran = true;
        await readJsonBody(request);
        return jsonResponse(context);
      },
    },
  }),
};

let app: WebApp;
let who: Credentials;

beforeAll(async () => {
  app = await startWebApp();
  who = await createCredentials(app);
});

beforeEach(() => {
  ran = false;
});

afterAll(async () => {
  await who?.remove();
  await app.close();
});

type Auth = { headers?: Record<string, string>; cookies?: Record<string, string> };
const call = (as: Rule, auth: Auth = {}, payload: unknown = {}) => {
  rule = as;
  return app.inject({ method: 'POST', url: '/api/v1/auth/logout', payload, ...auth });
};

const cookieOnly = () => ({ cookies: who.admin.cookies });
const wrongCsrf = () => ({ cookies: who.admin.cookies, headers: { 'x-csrf-token': 'wrong' } });
const withCsrf = () => who.admin.write;
const key = (scope: keyof Credentials['key']) => () => ({ headers: who.key[scope] });

describe.each<[Rule, allowed: [string, () => Auth][], refused: [string, () => Auth, error: string][]]>([
  ['signedIn', [['admin', cookieOnly], ['key without scopes', key('unscoped')]], []],
  [
    'read',
    [['admin', cookieOnly], ['read key', key('read')], ['write key', key('write')]],
    [['key without scopes', key('unscoped'), 'forbidden']],
  ],
  [
    'write',
    [['admin with CSRF', withCsrf], ['write key', key('write')]],
    [
      ['admin without CSRF', cookieOnly, 'csrf_required'],
      ['admin with wrong CSRF', wrongCsrf, 'csrf_required'],
      ['read key', key('read'), 'forbidden'],
    ],
  ],
  ['adminRead', [['admin', cookieOnly]], [['full-access key', key('all'), 'forbidden']]],
  [
    'adminWrite',
    [['admin with CSRF', withCsrf]],
    [
      ['admin without CSRF', cookieOnly, 'csrf_required'],
      ['full-access key', key('all'), 'forbidden'],
    ],
  ],
])('access.%s', (as, allowed, refused) => {
  test.each(allowed)('lets %s in', async (_who, auth) => {
    const res = await call(as, auth());
    assert.equal(res.statusCode, 200, res.body);
  });

  test.each(refused)('refuses %s', async (_who, auth, error) => {
    assertApiError(await call(as, auth()), 403, error);
    assert.equal(ran, false);
  });

  test('refuses an anonymous caller before the body is read', async () => {
    assertApiError(await call(as, { headers: { 'content-type': 'application/json' } }, '{bad'), 401, 'unauthorized');
    assert.equal(ran, false);
  });
});

test('the handler knows who is calling', async () => {
  assert.equal((await call('write', key('write')())).json().auth.kind, 'apiKey');
  assert.equal((await call('adminWrite', withCsrf())).json().admin.adminId, who.admin.id);
});
