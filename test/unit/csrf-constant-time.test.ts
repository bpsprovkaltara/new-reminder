import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyReply } from 'fastify';
import { requireCsrfForAdmin, type WebRequest } from '../../src/web/auth';

function makeReq(cookie: string | undefined, header: string | undefined): WebRequest {
  return {
    webAuth: { kind: 'admin', adminId: 'admin-1', email: 'a@example.com' },
    cookies: cookie === undefined ? {} : { web_csrf: cookie },
    headers: header === undefined ? {} : { 'x-csrf-token': header },
  } as unknown as WebRequest;
}

function makeReply(): FastifyReply & { statusCode?: number; body?: unknown } {
  const reply = {
    code(c: number) {
      reply.statusCode = c;
      return reply;
    },
    send(b: unknown) {
      reply.body = b;
      return reply;
    },
  } as FastifyReply & { statusCode?: number; body?: unknown };
  return reply;
}

test('accepts a matching csrf token', () => {
  const req = makeReq('same-token-value-1234', 'same-token-value-1234');
  const reply = makeReply();
  assert.equal(requireCsrfForAdmin(req, reply), true);
  assert.equal(reply.statusCode, undefined);
});

test('rejects a mismatched csrf token of the same length', () => {
  const req = makeReq('aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbb');
  const reply = makeReply();
  assert.equal(requireCsrfForAdmin(req, reply), false);
  assert.equal(reply.statusCode, 403);
  assert.deepEqual(reply.body, { error: 'csrf_required' });
});

test('rejects tokens of different length without throwing (timingSafeEqual guard)', () => {
  const req = makeReq('short', 'a-much-longer-csrf-token-value');
  const reply = makeReply();
  assert.doesNotThrow(() => requireCsrfForAdmin(req, reply));
  assert.equal(reply.statusCode, 403);
});

test('rejects when the header is missing entirely', () => {
  const req = makeReq('cookie-value', undefined);
  const reply = makeReply();
  assert.equal(requireCsrfForAdmin(req, reply), false);
  assert.equal(reply.statusCode, 403);
});

test('non-admin auth (api key) bypasses the csrf check', () => {
  const req = { webAuth: { kind: 'apiKey', keyId: 'k1', scopes: ['write'] }, cookies: {}, headers: {} } as unknown as WebRequest;
  const reply = makeReply();
  assert.equal(requireCsrfForAdmin(req, reply), true);
});
