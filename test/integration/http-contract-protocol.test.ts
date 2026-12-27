import { afterAll, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';

// HTTP contract (#100): HEAD, unknown methods and paths, and unreadable bodies.
import {
  assertApiError,
  assertApiHeaders,
  createCredentials,
  startWebApp,
  type Credentials,
  type WebApp,
} from './support/web-app';

const BODY_LIMIT = 1_048_576;

let app: WebApp;
let who: Credentials;

beforeAll(async () => {
  app = await startWebApp();
  who = await createCredentials(app);
});

afterAll(async () => {
  await who?.remove();
  await app.close();
});

describe('HEAD', () => {
  test('answers like GET, without the body', async () => {
    for (const url of ['/livez', '/readyz', '/health', '/api/v1/users', '/api/v1/auth/me']) {
      const request = { url, headers: who.key.read };
      const [head, get] = [await app.inject({ ...request, method: 'HEAD' }), await app.inject(request)];
      assert.equal(head.statusCode, 200, url);
      assert.equal(head.statusCode, get.statusCode, url);
      assert.equal(head.headers['content-type'], get.headers['content-type'], url);
      assert.equal(head.body, '', url);
      assertApiHeaders(head);
    }
  });

  test('is guarded like GET', async () => {
    assert.equal((await app.inject({ method: 'HEAD', url: '/api/v1/users' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'HEAD', url: '/api/v1/settings', headers: who.key.all })).statusCode, 403);
  });

  test('on a POST-only or unknown API path -> 404', async () => {
    assert.equal((await app.inject({ method: 'HEAD', url: '/api/v1/auth/login' })).statusCode, 404);
    assert.equal((await app.inject({ method: 'HEAD', url: '/api/v1/nope' })).statusCode, 404);
  });
});

describe('unknown under /api/ is JSON 404, never the dashboard', () => {
  test.each([
    ['PUT', '/api/v1/users'],
    ['OPTIONS', '/api/v1/users'],
    ['DELETE', '/api/v1/auth/login'],
    ['GET', '/api/v1/auth/login'],
    ['PATCH', '/api/v1/overview'],
    ['GET', '/api/v1/nope'],
    ['POST', '/api/v1/nope'],
    ['GET', '/api/v1/users/'], // a trailing slash is another path
    ['GET', '/api/v1/auth/me/'],
    ['GET', '/api/v1/auth/nope'],
    ['OPTIONS', '/api/v1/auth/me'],
    ['GET', '/api/v1/auth/ME'], // paths are case-sensitive
    ['GET', '/api/v1/USERS'],
    ['GET', '/api/v2/users'],
    ['GET', '/api/'],
  ])('%s %s', async (method, url) => {
    // With valid credentials, so a 404 is not hiding a 401.
    assertApiError(await app.inject({ method, url, ...who.admin.write }), 404, 'not_found');
  });

  test('a path that cannot be decoded -> 400 bad_request', async () => {
    for (const url of ['/api/v1/auth/%', '/api/v1/auth/%zz']) {
      assertApiError(await app.inject({ url }), 400, 'bad_request');
    }
  });

  test('a GET outside /api/ is the dashboard shell, not cached', async () => {
    const res = await app.inject({ url: '/reminders/some-id' });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /^text\/html\b/);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.equal(res.headers['content-security-policy'], "frame-ancestors 'none'");
  });
});

describe('request bodies', () => {
  const post = (payload: string | undefined, contentType?: string, url = '/api/v1/reminders') =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: { ...who.key.write, 'content-type': contentType },
    });

  test('malformed JSON -> 400 bad_request', async () => {
    assertApiError(await post('{bad', 'application/json'), 400, 'bad_request');
    assertApiError(await post('{bad', 'application/json', '/api/v1/auth/login'), 400, 'bad_request');
  });

  test('empty body declared as JSON -> 400 bad_request', async () => {
    assertApiError(await post('', 'application/json'), 400, 'bad_request');
  });

  test('no body at all is an empty object, so the route names what is missing', async () => {
    assertApiError(await post(undefined), 400, 'missing_fields');
    assertApiError(await post(undefined, undefined, '/api/v1/notifications'), 400, 'phone_message_required');
    assertApiError(await post(undefined, undefined, '/api/v1/auth/login'), 400, 'email_password_required');
  });

  test('JSON that is not an object -> 400 validation_error', async () => {
    for (const payload of ['null', '[]', '"x"', '1']) {
      assertApiError(await post(payload, 'application/json'), 400, 'validation_error');
    }
  });

  test('a charset on the JSON content type is accepted; a form body -> 415', async () => {
    assertApiError(await post('{}', 'application/json; charset=utf-8'), 400, 'missing_fields');
    for (const url of ['/api/v1/reminders', '/api/v1/auth/login']) {
      assertApiError(await post('a=1', 'application/x-www-form-urlencoded', url), 415, 'unsupported_media_type');
      assertApiError(await post('a=1', undefined, url), 415, 'unsupported_media_type');
    }
  });

  test('1 MiB is accepted; one byte more -> 413 payload_too_large', async () => {
    const jsonOf = (bytes: number) => `{"pad":"${'x'.repeat(bytes - '{"pad":""}'.length)}"}`;
    assertApiError(await post(jsonOf(BODY_LIMIT), 'application/json'), 400, 'missing_fields');
    assertApiError(await post(jsonOf(BODY_LIMIT), 'application/json', '/api/v1/auth/login'), 400, 'email_password_required');
    // Logout ignores its body, but the limit holds on every route.
    for (const url of ['/api/v1/reminders', '/api/v1/auth/login', '/api/v1/auth/logout']) {
      assertApiError(await post(jsonOf(BODY_LIMIT + 1), 'application/json', url), 413, 'payload_too_large');
    }
  });
});
