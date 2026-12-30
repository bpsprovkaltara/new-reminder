import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

/** `people` = Google accounts and their claims, for tests that use a real browser. */
export function fakeAccounts(people: Record<string, Record<string, unknown>> = {}) {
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
      if (pathname !== '/api/auth/oauth2/token') return page(request) ?? new Response(null, { status: 404 });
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

  function approve(query: URLSearchParams, claims: Record<string, unknown>) {
    const code = randomUUID();
    grants.set(code, { query, claims });
    return '/api/v1/auth/sso/callback?' + new URLSearchParams({ code, state: query.get('state')! });
  }

  /** What a browser sees: the login page, the answer from Google, and logout. */
  function page(request: Request): Response | null {
    const { pathname, searchParams: query, href } = new URL(request.url);
    const go = (location: string, cookie?: string) =>
      new Response(null, { status: 302, headers: { location, ...(cookie && { 'set-cookie': cookie }) } });
    if (pathname === '/api/auth/oauth2/authorize') {
      const callback = query.get('redirect_uri')!;
      const claims = people[new Bun.CookieMap(request.headers.get('cookie') ?? '').get('accounts_test') ?? ''];
      if (claims) return go(new URL(approve(query, claims), callback).href);
      if (query.get('prompt') === 'none') {
        return go(callback + '?' + new URLSearchParams({ error: 'login_required', state: query.get('state')! }));
      }
      const google = 'https://accounts.google.com/o/oauth2/v2/auth?' +
        new URLSearchParams({ redirect_uri: issuer + '/callback/google', state: btoa(href) });
      return new Response(
        `<!doctype html><title>Accounts</title><button onclick="location.assign('${google}')">Masuk dengan Google</button>`,
        { headers: { 'content-type': 'text/html' } },
      );
    }
    if (pathname === '/api/auth/callback/google') {
      return go(atob(query.get('state')!), `accounts_test=${query.get('code')}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (pathname === '/api/auth/oauth2/end-session') {
      return go(query.get('post_logout_redirect_uri')!, 'accounts_test=; Path=/; Max-Age=0');
    }
    return null;
  }
  return {
    config: {
      ACCOUNTS_URL: origin, ACCOUNTS_CLIENT_ID: client, ACCOUNTS_CLIENT_SECRET: secret,
      ACCOUNTS_SSO_ENABLED: true, WEB_PUBLIC_URL: 'https://reminder.example.test',
    },
    tokens,
    faults,
    approve,
    stop: () => server.stop(true),
  };
}
