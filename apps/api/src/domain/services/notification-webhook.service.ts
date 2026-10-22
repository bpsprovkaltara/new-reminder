import { createHmac } from 'node:crypto';
import net from 'node:net';
import { lookup } from 'node:dns/promises';

export type NotificationWebhookPayload = {
  id: string;
  phone: string;
  status: 'SENT' | 'FAILED' | 'EXPIRED';
  event: 'notification.sent' | 'notification.failed' | 'notification.expired';
  sentAt: string | null;
  error: string | null;
  timestamp: string;
};

export function buildNotificationWebhookPayload(params: {
  id: string;
  phone: string;
  status: 'SENT' | 'FAILED' | 'EXPIRED';
  sentAt?: Date | null;
  error?: string | null;
}): NotificationWebhookPayload {
  const event =
    params.status === 'SENT'
      ? 'notification.sent'
      : params.status === 'EXPIRED'
        ? 'notification.expired'
        : 'notification.failed';
  return {
    id: params.id,
    phone: params.phone,
    status: params.status,
    event,
    sentAt: params.sentAt ? params.sentAt.toISOString() : null,
    error: params.error ?? null,
    timestamp: new Date().toISOString(),
  };
}

export function signNotificationWebhookBody(body: string, secret: string): string {
  const digest = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

/**
 * Cheap, synchronous shape check for a callback URL (no DNS). Accepts only
 * http(s) and forbids embedded credentials. Use this for fast request-time
 * rejection; SSRF safety against private targets is enforced separately by
 * {@link assertPublicHttpUrl}, which must run again inside the worker.
 */
export function isValidCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Non-routable / internal IP ranges a webhook must never be sent to. Blocks the
 * classic SSRF targets: loopback, RFC1918 private, link-local (incl. the cloud
 * metadata endpoint 169.254.169.254), CGNAT, multicast, reserved, and the IPv6
 * equivalents (ULA, link-local, loopback).
 */
const blockedRanges = (() => {
  const bl = new net.BlockList();
  bl.addSubnet('0.0.0.0', 8, 'ipv4');
  bl.addSubnet('10.0.0.0', 8, 'ipv4');
  bl.addSubnet('100.64.0.0', 10, 'ipv4');
  bl.addSubnet('127.0.0.0', 8, 'ipv4');
  bl.addSubnet('169.254.0.0', 16, 'ipv4');
  bl.addSubnet('172.16.0.0', 12, 'ipv4');
  bl.addSubnet('192.0.0.0', 24, 'ipv4');
  bl.addSubnet('192.0.2.0', 24, 'ipv4');
  bl.addSubnet('192.168.0.0', 16, 'ipv4');
  bl.addSubnet('198.18.0.0', 15, 'ipv4');
  bl.addSubnet('198.51.100.0', 24, 'ipv4');
  bl.addSubnet('203.0.113.0', 24, 'ipv4');
  bl.addSubnet('224.0.0.0', 4, 'ipv4');
  bl.addSubnet('240.0.0.0', 4, 'ipv4');
  bl.addAddress('::', 'ipv6');
  bl.addAddress('::1', 'ipv6');
  bl.addSubnet('64:ff9b::', 96, 'ipv6');
  bl.addSubnet('fc00::', 7, 'ipv6');
  bl.addSubnet('fe80::', 10, 'ipv6');
  bl.addSubnet('ff00::', 8, 'ipv6');
  bl.addSubnet('2001:db8::', 32, 'ipv6');
  return bl;
})();

export function isBlockedAddress(address: string, family: number): boolean {
  // Normalize IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1) to its embedded IPv4.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped && net.isIPv4(mapped[1])) return blockedRanges.check(mapped[1], 'ipv4');
  return blockedRanges.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export class UnsafeCallbackUrlError extends Error {
  constructor(public readonly reason: string) {
    super(`unsafe callback url: ${reason}`);
    this.name = 'UnsafeCallbackUrlError';
  }
}

/**
 * DNS could not answer in time (timeout or resolver failure): unlike
 * {@link UnsafeCallbackUrlError} this says nothing about the target, so callers retry.
 */
export class CallbackDnsUnavailableError extends Error {
  constructor(public readonly code: string) {
    super(`callback dns unavailable: ${code}`);
    this.name = 'CallbackDnsUnavailableError';
  }
}

const DNS_LOOKUP_TIMEOUT_MS = 3_000;
/** getaddrinfo answers that mean the name has no address: permanent, not transient. */
const DNS_NO_SUCH_HOST = new Set(['ENOTFOUND', 'ENODATA']);

async function lookupWithTimeout(host: string): Promise<Array<{ address: string; family: number }>> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CallbackDnsUnavailableError('timeout')), DNS_LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookup(host, { all: true, verbatim: true }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve a callback URL's host and reject it if the host (literal IP) or any
 * resolved A/AAAA record falls in a non-routable range — the core SSRF guard.
 * Throws {@link UnsafeCallbackUrlError} on any violation, or
 * {@link CallbackDnsUnavailableError} when DNS times out or fails transiently;
 * returns the parsed URL otherwise. Must be called both at request time and again in the worker, since
 * BullMQ payloads can be replayed and DNS can change between checks.
 *
 * Residual risk: Node's fetch re-resolves DNS on connect, so a TOCTOU/DNS-rebind
 * window remains. `allowPrivate` (operator opt-in) bypasses the check for
 * intentional internal callback hosts.
 */
export async function assertPublicHttpUrl(url: string, allowPrivate = false): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeCallbackUrlError('invalid_url');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeCallbackUrlError('invalid_protocol');
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeCallbackUrlError('userinfo_forbidden');
  }
  if (allowPrivate) return parsed;

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const literal = net.isIP(host);
  if (literal) {
    if (isBlockedAddress(host, literal)) throw new UnsafeCallbackUrlError('blocked_ip');
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupWithTimeout(host);
  } catch (err) {
    if (err instanceof CallbackDnsUnavailableError) throw err;
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown';
    if (DNS_NO_SUCH_HOST.has(code)) throw new UnsafeCallbackUrlError('dns_failed');
    throw new CallbackDnsUnavailableError(code);
  }
  if (records.length === 0) throw new UnsafeCallbackUrlError('dns_empty');
  for (const r of records) {
    if (isBlockedAddress(r.address, r.family)) throw new UnsafeCallbackUrlError('blocked_ip');
  }
  return parsed;
}
