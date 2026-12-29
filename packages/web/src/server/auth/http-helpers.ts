/**
 * HTTP request inspection, cookie transport, and same-origin CSRF enforcement helpers.
 */

import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { HttpError } from '../http.ts';

export const ACCESS_COOKIE_NAME = 'dirijen_at';
export const REFRESH_COOKIE_NAME = 'dirijen_rt';

export interface ConnInfo {
  readonly remoteAddress?: string;
  readonly encrypted?: boolean;
}

export type ConnInfoResolver = (c: Context) => ConnInfo;

export function createWebConnInfoResolver(): ConnInfoResolver {
  return (c: Context): ConnInfo => {
    const bindings = c.env as
      | {
          remoteAddress?: string;
          encrypted?: boolean;
          server?: { incoming?: { socket?: { remoteAddress?: string; encrypted?: boolean } } };
          incoming?: { socket?: { remoteAddress?: string; encrypted?: boolean } };
        }
      | undefined;

    const incomingSocket = bindings?.incoming?.socket ?? bindings?.server?.incoming?.socket;
    const remoteAddress = bindings?.remoteAddress ?? incomingSocket?.remoteAddress;
    const encrypted = bindings?.encrypted ?? incomingSocket?.encrypted;

    return {
      ...(remoteAddress !== undefined ? { remoteAddress } : {}),
      ...(encrypted !== undefined ? { encrypted } : {}),
    };
  };
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

/** Methods that cannot mutate state, so they are exempt from same-origin enforcement. */
export function isSafeMethod(method: string): boolean {
  return ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

function firstHeaderToken(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim();
  return first && first !== '' ? first : undefined;
}

export function createAuthRequestHelpers(options: {
  readonly trustProxy: boolean;
  readonly resolveConnInfo: ConnInfoResolver;
  readonly accessTtlSeconds: number;
  readonly refreshTtlSeconds: number;
}) {
  const { trustProxy, resolveConnInfo, accessTtlSeconds, refreshTtlSeconds } = options;

  const clientIpOf = (c: Context): string => {
    if (trustProxy) {
      const cfIp = firstHeaderToken(c.req.header('cf-connecting-ip'));
      if (cfIp) return cfIp;
      const realIp = firstHeaderToken(c.req.header('x-real-ip'));
      if (realIp) return realIp;
      const forwardedFor = firstHeaderToken(c.req.header('x-forwarded-for'));
      if (forwardedFor) return forwardedFor;
    }
    const info = resolveConnInfo(c);
    if (info.remoteAddress) return info.remoteAddress;
    return 'unknown';
  };

  const isSecureRequest = (c: Context): boolean => {
    if (trustProxy) {
      const xfProto = firstHeaderToken(c.req.header('x-forwarded-proto'))?.toLowerCase();
      if (xfProto === 'https') return true;
      if (xfProto === 'http') return false;
    }
    const info = resolveConnInfo(c);
    if (info.encrypted === true) return true;
    try {
      return new URL(c.req.url).protocol === 'https:';
    } catch {
      return false;
    }
  };

  const expectedOriginsForRequest = (c: Context): Set<string> => {
    const origins = new Set<string>();
    const scheme = isSecureRequest(c) ? 'https' : 'http';
    const hostHeader = firstHeaderToken(c.req.header('host'));
    if (hostHeader) origins.add(`${scheme}://${hostHeader}`);
    if (trustProxy) {
      const xfHost = firstHeaderToken(c.req.header('x-forwarded-host'));
      if (xfHost) origins.add(`${scheme}://${xfHost}`);
    }
    try {
      origins.add(new URL(c.req.url).origin);
    } catch {
      // Ignore malformed request URL.
    }
    return origins;
  };

  const enforceSameOrigin = (c: Context, opts: { requireHeader?: boolean } = {}): void => {
    const secFetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite !== undefined) {
      if (secFetchSite !== 'same-origin') {
        throw new HttpError(403, 'CSRF_REJECTED', 'cross-origin cookie request rejected');
      }
      return;
    }

    const originHeader = c.req.header('origin')?.trim();
    if (originHeader !== undefined) {
      let parsedOrigin: string;
      try {
        parsedOrigin = new URL(originHeader).origin;
      } catch {
        throw new HttpError(403, 'CSRF_REJECTED', 'invalid request origin');
      }
      if (!expectedOriginsForRequest(c).has(parsedOrigin)) {
        throw new HttpError(403, 'CSRF_REJECTED', 'cross-origin request rejected');
      }
      return;
    }

    if (opts.requireHeader) {
      throw new HttpError(403, 'CSRF_REJECTED', 'same-origin header is required for cookie authentication');
    }
  };

  const setAuthCookies = (c: Context, issued: { accessToken: string; refreshToken: string }): void => {
    const secure = isSecureRequest(c);
    setCookie(c, ACCESS_COOKIE_NAME, issued.accessToken, {
      httpOnly: true,
      sameSite: 'Lax',
      secure,
      path: '/api',
      maxAge: accessTtlSeconds,
    });
    setCookie(c, REFRESH_COOKIE_NAME, issued.refreshToken, {
      httpOnly: true,
      sameSite: 'Strict',
      secure,
      path: '/api/auth',
      maxAge: refreshTtlSeconds,
    });
  };

  const clearAuthCookies = (c: Context): void => {
    const secure = isSecureRequest(c);
    deleteCookie(c, ACCESS_COOKIE_NAME, { path: '/api', httpOnly: true, sameSite: 'Lax', secure });
    deleteCookie(c, REFRESH_COOKIE_NAME, { path: '/api/auth', httpOnly: true, sameSite: 'Strict', secure });
  };

  return {
    clientIpOf,
    isSecureRequest,
    enforceSameOrigin,
    setAuthCookies,
    clearAuthCookies,
  };
}
