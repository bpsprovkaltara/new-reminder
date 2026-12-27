import { BlockList, isIP } from 'node:net';

/** Named ranges `WEB_TRUST_PROXY` accepts, as proxy-addr defines them. */
const NAMED_RANGES: Record<string, string[]> = {
  loopback: ['127.0.0.1/8', '::1/128'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
  uniquelocal: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');
/** A dual-stack socket reports an IPv4 peer as `::ffff:10.0.0.1`. */
const normalize = (address: string) => address.trim().replace(/^::ffff:(?=\d+\.)/i, '');

/**
 * Compiles `env.WEB_TRUST_PROXY` into "which client sent this?": walk from the
 * socket peer back through X-Forwarded-For for as long as each hop is a trusted
 * proxy. An entry the client forged sits further left, so it is never reached.
 */
export function createClientIpResolver(
  trustProxy: string | false,
): (peer: string, forwardedFor: string | null) => string {
  const trusted = new BlockList();
  const entries = trustProxy ? trustProxy.split(',').map((entry) => entry.trim()).filter(Boolean) : [];
  for (const entry of entries.flatMap((name) => NAMED_RANGES[name] ?? [name])) {
    const [address = '', prefix] = entry.split('/');
    if (!isIP(address)) throw new Error(`WEB_TRUST_PROXY: invalid proxy address "${entry}"`);
    if (prefix === undefined) trusted.addAddress(address, family(address));
    else trusted.addSubnet(address, Number(prefix), family(address));
  }
  const isTrusted = (address: string) => isIP(address) !== 0 && trusted.check(address, family(address));

  return (peer, forwardedFor) => {
    let client = normalize(peer);
    const hops = forwardedFor?.split(',').map(normalize).filter(Boolean) ?? [];
    while (hops.length > 0 && isTrusted(client)) client = hops.pop()!;
    return client;
  };
}
