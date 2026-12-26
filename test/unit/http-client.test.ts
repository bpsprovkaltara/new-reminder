import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { createInject, type HttpHandler } from '../support/http-client';

/** Answers with what the server would have received. */
const echo: HttpHandler = async (request, client) =>
  Response.json({
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: await request.text(),
    address: client.address,
  });

describe('createInject', () => {
  test('defaults to a bodyless GET from loopback', async () => {
    const got = (await createInject(echo)({ url: '/a?b=1' })).json();
    assert.equal(got.method, 'GET');
    assert.equal(new URL(got.url).pathname + new URL(got.url).search, '/a?b=1');
    assert.equal(got.body, '');
    assert.equal(got.headers['content-type'], undefined);
    assert.equal(got.address, '127.0.0.1');
  });

  test('sends an object payload as JSON', async () => {
    const got = (await createInject(echo)({ method: 'POST', url: '/', payload: { a: 1 } })).json();
    assert.equal(got.body, '{"a":1}');
    assert.equal(got.headers['content-type'], 'application/json');
  });

  test('sends a string payload untouched, without inventing a content type', async () => {
    const got = (await createInject(echo)({ method: 'POST', url: '/', payload: '{bad' })).json();
    assert.equal(got.body, '{bad');
    assert.equal(got.headers['content-type'], undefined);
  });

  test('passes headers, cookies and the peer address; skips undefined headers', async () => {
    const got = (
      await createInject(echo)({
        url: '/',
        headers: { 'X-Api-Key': 'k', 'x-none': undefined },
        cookies: { a: '1', b: 'x y' },
        remoteAddress: '198.51.100.7',
      })
    ).json();
    assert.equal(got.headers['x-api-key'], 'k');
    assert.equal('x-none' in got.headers, false);
    assert.equal(got.headers.cookie, 'a=1; b=x%20y');
    assert.equal(got.address, '198.51.100.7');
  });

  test('returns status, lower-case headers, body, and every Set-Cookie', async () => {
    const handler: HttpHandler = async () => {
      const headers = new Headers({ 'X-Test': 'yes' });
      headers.append('Set-Cookie', 'a=1; Path=/');
      headers.append('Set-Cookie', 'b=2; Path=/');
      return new Response('hello', { status: 418, headers });
    };
    const res = await createInject(handler)({ url: '/' });
    assert.equal(res.statusCode, 418);
    assert.equal(res.headers['x-test'], 'yes');
    assert.equal(res.body, 'hello');
    assert.deepEqual(res.headers['set-cookie'], ['a=1; Path=/', 'b=2; Path=/']);
  });
});
