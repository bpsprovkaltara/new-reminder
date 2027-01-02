import { createCipheriv, createDecipheriv, createHash, createPublicKey, hkdfSync, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { assertWebSecrets } from './auth';

function origin(value: string) {
  const url = new URL(value);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.href !== url.origin + '/') throw new Error('Invalid SSO origin');
  return url.origin;
}

export function accountsConfig() {
  if (!env.ACCOUNTS_CLIENT_ID.trim() || !env.ACCOUNTS_CLIENT_SECRET.trim()) throw new Error('Missing Accounts client');
  const app = origin(env.WEB_PUBLIC_URL);
  return {
    app, issuer: origin(env.ACCOUNTS_URL) + '/api/auth', client: env.ACCOUNTS_CLIENT_ID,
    redirectUri: app + '/api/v1/auth/sso/callback',
  };
}

function key(purpose: string) {
  assertWebSecrets();
  return Buffer.from(hkdfSync('sha256', env.WEB_JWT_ACCESS_SECRET, 'new-reminder:sso:v1', purpose, 32));
}

export function seal(purpose: string, data: object) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(purpose), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

export function unseal<T>(purpose: string, value?: string): T | null {
  if (!value) return null;
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.length <= 28 || bytes.toString('base64url') !== value) return null;
    const decipher = createDecipheriv('aes-256-gcm', key(purpose), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

export class AccountsUnavailable extends Error {}

async function fetchAccounts(url: string, signal: AbortSignal, init?: RequestInit) {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal });
    if (response.status >= 500) throw new AccountsUnavailable();
    return { ok: response.ok, data: await response.json() };
  } catch {
    throw new AccountsUnavailable();
  }
}

export async function authorize(state: string, silent: boolean, signal: AbortSignal) {
  const { issuer, client, redirectUri } = accountsConfig();
  const { ok, data } = await fetchAccounts(issuer + '/.well-known/openid-configuration', signal);
  // Only the configured issuer may receive the code, client secret or logout hint.
  if (!ok || data?.issuer !== issuer || data.authorization_endpoint !== issuer + '/oauth2/authorize' ||
      data.token_endpoint !== issuer + '/oauth2/token' || data.jwks_uri !== issuer + '/jwks') {
    throw new AccountsUnavailable();
  }
  const verifier = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code', scope: 'openid profile email', client_id: client, redirect_uri: redirectUri,
    state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(silent && { prompt: 'none' }),
  });
  return { url: issuer + '/oauth2/authorize?' + query, verifier, nonce };
}

export async function exchange(code: string, verifier: string, nonce: string, signal: AbortSignal) {
  const { issuer, client, redirectUri } = accountsConfig();
  const basic = Buffer.from(client + ':' + env.ACCOUNTS_CLIENT_SECRET).toString('base64');
  const { ok, data } = await fetchAccounts(issuer + '/oauth2/token', signal, {
    method: 'POST',
    headers: { authorization: 'Basic ' + basic },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
    }),
  });
  if (!ok && data?.error === 'invalid_grant') return null;
  if (!ok || typeof data?.id_token !== 'string') throw new Error('Invalid token response');
  const idToken: string = data.id_token;
  const kid = jwt.decode(idToken, { complete: true })?.header.kid;
  if (!kid) throw new Error('Missing signing key ID');
  const jwks = await fetchAccounts(issuer + '/jwks', signal);
  if (!jwks.ok || !Array.isArray(jwks.data?.keys)) throw new AccountsUnavailable();
  const jwk = jwks.data.keys.find((k: JsonWebKey & { kid?: string }) =>
    k.kid === kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'));
  if (!jwk) throw new Error('Unknown signing key');
  const claims = jwt.verify(idToken, createPublicKey({ key: jwk, format: 'jwk' }), {
    algorithms: ['RS256'], issuer, audience: client,
  });
  if (typeof claims === 'string' || typeof claims.exp !== 'number' ||
      (Array.isArray(claims.aud) && claims.aud.length !== 1) ||
      (claims.azp !== undefined && claims.azp !== client)) throw new Error('Invalid ID token');
  if (claims.nonce !== nonce) return null;
  return { idToken, menaraId: typeof claims.menara_id === 'string' ? claims.menara_id : '' };
}
