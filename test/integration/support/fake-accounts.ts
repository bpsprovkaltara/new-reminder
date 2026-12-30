import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

export function fakeAccounts() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256', use: 'sig' };
  const client = 'new-reminder';
  const secret = randomUUID();
  const grants = new Map<string, { query: URLSearchParams; claims: Record<string, unknown> }>();
  const tokens: string[] = [];
  const faults = { hang: '', unavailable: '' };
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (faults.hang && pathname.endsWith(faults.hang)) return new Promise<Response>(() => {});
      if (faults.unavailable && pathname.endsWith(faults.unavailable)) return new Response(null, { status: 503 });
      if (pathname === '/api/auth/.well-known/openid-configuration') {
        return Response.json({
          issuer, authorization_endpoint: issuer + '/oauth2/authorize',
          token_endpoint: issuer + '/oauth2/token', jwks_uri: issuer + '/jwks',
        });
      }
      if (pathname === '/api/auth/jwks') return Response.json({ keys: [key] });
      if (pathname !== '/api/auth/oauth2/token') return new Response(null, { status: 404 });
      const body = new URLSearchParams(await request.text());
      const code = body.get('code') ?? '';
      const grant = grants.get(code);
      grants.delete(code);
      const verifier = body.get('code_verifier') ?? '';
      if (
        !grant || request.method !== 'POST' || body.get('grant_type') !== 'authorization_code' ||
        request.headers.get('authorization') !== 'Basic ' + btoa(client + ':' + secret) ||
        body.get('redirect_uri') !== grant.query.get('redirect_uri') || verifier.length < 43 ||
        createHash('sha256').update(verifier).digest('base64url') !== grant.query.get('code_challenge')
      ) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const claims = {
        iss: issuer, aud: client, sub: randomUUID(), exp: Math.floor(Date.now() / 1000) + 43200,
        nonce: grant.query.get('nonce'), ...grant.claims,
      };
      const token = jwt.sign(JSON.parse(JSON.stringify(claims)), grant.claims.badSignature ? wrongKey : privateKey, {
        algorithm: 'RS256', keyid: key.kid,
      });
      tokens.push(token);
      return Response.json({ id_token: token, access_token: randomUUID(), token_type: 'Bearer' });
    },
  });
  const origin = 'http://localhost:' + server.port;
  const issuer = origin + '/api/auth';
  return {
    config: {
      ACCOUNTS_URL: origin, ACCOUNTS_CLIENT_ID: client, ACCOUNTS_CLIENT_SECRET: secret,
      ACCOUNTS_SSO_ENABLED: true, WEB_PUBLIC_URL: 'https://reminder.example.test',
    },
    tokens,
    faults,
    approve(query: URLSearchParams, claims: Record<string, unknown>) {
      const code = randomUUID();
      grants.set(code, { query, claims });
      return '/api/v1/auth/sso/callback?' + new URLSearchParams({ code, state: query.get('state')! });
    },
    stop: () => server.stop(true),
  };
}
