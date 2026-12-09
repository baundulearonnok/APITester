import dns from 'node:dns/promises';
import net from 'node:net';

export interface SsrfValidationOptions {
  allowPrivateNetwork?: boolean;
  resolveDns?: boolean;
}

export class SsrfBlockedError extends Error {
  readonly code = 'SSRF_BLOCKED';
  readonly reason: string;
  readonly url: string;

  constructor(url: string, reason: string) {
    super(`Blocked outbound URL (${reason}): ${url}`);
    this.name = 'SsrfBlockedError';
    this.url = url;
    this.reason = reason;
  }
}

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
]);

const LOOPBACK_AND_LOCAL_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((part) => Number(part));
  return (
    (((parts[0] ?? 0) << 24) |
      ((parts[1] ?? 0) << 16) |
      ((parts[2] ?? 0) << 8) |
      (parts[3] ?? 0)) >>>
    0
  );
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isMetadataIp(ip: string): boolean {
  const normalized = unwrapMappedIpv6(ip).toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(normalized)) return true;

  if (net.isIPv4(normalized)) {
    const ipInt = ipv4ToInt(normalized);
    // 169.254.169.254/32 and AWS ECS metadata 169.254.170.2/32
    return inCidr4(ipInt, '169.254.169.254', 32) || inCidr4(ipInt, '169.254.170.2', 32);
  }
  return false;
}

export function unwrapMappedIpv6(ip: string): string {
  const lower = ip.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const tail = lower.slice('::ffff:'.length);
    if (net.isIPv4(tail)) {
      return tail;
    }
    // Handle hex form like ::ffff:7f00:1
    const hexParts = tail.split(':');
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0] ?? '', 16);
      const lo = Number.parseInt(hexParts[1] ?? '', 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  }
  return ip;
}

export function classifyIpAddress(rawIp: string): 'public' | 'loopback' | 'private' | 'link_local' | 'reserved' {
  const ip = unwrapMappedIpv6(rawIp.trim().toLowerCase());

  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    if (inCidr4(ipInt, '127.0.0.0', 8)) return 'loopback';
    if (inCidr4(ipInt, '0.0.0.0', 8)) return 'reserved';
    if (inCidr4(ipInt, '10.0.0.0', 8)) return 'private';
    if (inCidr4(ipInt, '172.16.0.0', 12)) return 'private';
    if (inCidr4(ipInt, '192.168.0.0', 16)) return 'private';
    if (inCidr4(ipInt, '169.254.0.0', 16)) return 'link_local';
    if (inCidr4(ipInt, '100.64.0.0', 10)) return 'private'; // CGNAT
    if (inCidr4(ipInt, '192.0.0.0', 24)) return 'reserved';
    if (inCidr4(ipInt, '192.0.2.0', 24)) return 'reserved';
    if (inCidr4(ipInt, '198.18.0.0', 15)) return 'reserved';
    if (inCidr4(ipInt, '198.51.100.0', 24)) return 'reserved';
    if (inCidr4(ipInt, '203.0.113.0', 24)) return 'reserved';
    if (inCidr4(ipInt, '224.0.0.0', 4)) return 'reserved';
    if (inCidr4(ipInt, '240.0.0.0', 4)) return 'reserved';
    return 'public';
  }

  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return 'loopback';
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return 'reserved';
    // fc00::/7 Unique Local Addresses
    if (ip.startsWith('fc') || ip.startsWith('fd')) return 'private';
    // fe80::/10 Link-Local
    if (/^fe[89ab]/i.test(ip)) return 'link_local';
    // ff00::/8 Multicast
    if (ip.startsWith('ff')) return 'reserved';
    return 'public';
  }

  return 'reserved';
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export function validateOutboundUrlSync(
  rawUrl: string,
  options: Omit<SsrfValidationOptions, 'resolveDns'> = {},
): URL {
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, 'malformed URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(rawUrl, `disallowed scheme "${parsed.protocol}"`);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError(rawUrl, 'embedded URL credentials are not allowed');
  }

  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());
  if (!hostname) {
    throw new SsrfBlockedError(rawUrl, 'missing hostname');
  }

  if (BLOCKED_METADATA_HOSTS.has(hostname) || isMetadataIp(hostname)) {
    throw new SsrfBlockedError(rawUrl, 'cloud metadata endpoint is always blocked');
  }

  if (!allowPrivateNetwork) {
    if (
      LOOPBACK_AND_LOCAL_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new SsrfBlockedError(
        rawUrl,
        `private/local hostname "${hostname}" requires allowPrivateNetwork=true`,
      );
    }
  }

  if (net.isIP(hostname) !== 0) {
    const kind = classifyIpAddress(hostname);
    if (kind === 'link_local' || kind === 'reserved') {
      throw new SsrfBlockedError(rawUrl, `${kind} IP address "${hostname}" is blocked`);
    }
    if (!allowPrivateNetwork && (kind === 'loopback' || kind === 'private')) {
      throw new SsrfBlockedError(
        rawUrl,
        `${kind} IP "${hostname}" requires allowPrivateNetwork=true`,
      );
    }
  }

  return parsed;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: SsrfValidationOptions = {},
): Promise<URL> {
  const parsed = validateOutboundUrlSync(rawUrl, options);
  const allowPrivateNetwork = options.allowPrivateNetwork ?? false;
  const resolveDns = options.resolveDns ?? true;
  const hostname = stripIpv6Brackets(parsed.hostname.toLowerCase());

  if (resolveDns && net.isIP(hostname) === 0) {
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      // Allow downstream fetch to surface standard network/DNS error if resolution fails
      return parsed;
    }

    for (const record of records) {
      if (isMetadataIp(record.address)) {
        throw new SsrfBlockedError(rawUrl, `DNS resolved to metadata IP "${record.address}"`);
      }
      const kind = classifyIpAddress(record.address);
      if (kind === 'link_local' || kind === 'reserved') {
        throw new SsrfBlockedError(
          rawUrl,
          `DNS resolved to ${kind} IP "${record.address}"`,
        );
      }
      if (!allowPrivateNetwork && (kind === 'loopback' || kind === 'private')) {
        throw new SsrfBlockedError(
          rawUrl,
          `DNS resolved to ${kind} IP "${record.address}" without allowPrivateNetwork=true`,
        );
      }
    }
  }

  return parsed;
}
