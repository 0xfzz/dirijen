/**
 * Host vetting for unauthenticated (`--no-auth`) servers.
 *
 * Binding loopback only limits which sockets can connect. A page open in the
 * operator's own browser still can, including via DNS rebinding (an attacker
 * domain that resolves to 127.0.0.1), so the requested authority is checked too.
 */

import type { Context } from 'hono';
import { HttpError } from '../http.ts';

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1',
  'localhost',
]);

/** Canonical hostname of `host`, `host:port` or a bare IPv6 address; `null` when malformed. */
function canonicalHostname(authority: string): string | null {
  if (/[/\\@?#]/.test(authority)) return null;
  const isBareIpv6 = !authority.startsWith('[') && authority.split(':').length > 2;
  try {
    const { hostname } = new URL(`http://${isBareIpv6 ? `[${authority}]` : authority}`);
    return hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** Build a guard accepting loopback names plus operator-declared `extraHosts`. */
export function createHostGuard(extraHosts: readonly string[] = []): (c: Context) => void {
  const allowed = new Set([...LOOPBACK_HOSTS, ...extraHosts].map(canonicalHostname));
  allowed.delete(null);
  return (c) => {
    const authority = c.req.header('host') ?? new URL(c.req.url).host;
    const hostname = canonicalHostname(authority);
    if (hostname === null || !allowed.has(hostname)) {
      throw new HttpError(
        403,
        'HOST_REJECTED',
        'request host is not allowed while authentication is disabled (see DIRIJEN_WEB_ALLOWED_HOSTS)',
      );
    }
  };
}
