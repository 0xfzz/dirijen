/**
 * Authentication lifecycle endpoints (`/api/auth/*`).
 */

import { getCookie } from 'hono/cookie';
import * as v from 'valibot';
import { REFRESH_COOKIE_NAME } from '../auth.ts';
import { HttpError } from '../http.ts';
import { parseJsonBody, type WireModule } from '../router.ts';

const loginSchema = v.object({
  password: v.string(),
  tokenDelivery: v.optional(v.picklist(['cookie', 'json'])),
});

const refreshSchema = v.object({
  refreshToken: v.optional(v.string()),
});

export const authRoutes: WireModule = {
  name: 'auth',
  register(app, { auth }) {
    app.get('/api/auth/status', async (c) => {
      c.header('cache-control', 'no-store');
      if (!auth.enabled) {
        return c.json({ authEnabled: false, authenticated: true });
      }
      const authed = await auth.authenticateRequest(c);
      return c.json({
        authEnabled: true,
        authenticated: authed !== null,
        ...(authed ? { expiresAt: authed.claims.expiresAt } : {}),
      });
    });

    app.post('/api/auth/login', async (c) => {
      c.header('cache-control', 'no-store');
      if (!auth.enabled) {
        throw new HttpError(400, 'AUTH_DISABLED', 'authentication is disabled on this server');
      }

      // If browser metadata headers are present, block cross-site login CSRF.
      auth.enforceSameOrigin(c, { requireHeader: false });

      const body = await parseJsonBody(c, loginSchema);
      const delivery = body.tokenDelivery ?? 'cookie';
      const issued = await auth.login({
        password: body.password,
        delivery,
        clientIp: auth.clientIpOf(c),
      });

      if (delivery === 'cookie') {
        auth.setAuthCookies(c, issued);
        return c.json({
          accessToken: issued.accessToken,
          expiresAt: issued.expiresAt,
          expiresInSeconds: issued.expiresInSeconds,
        });
      }

      return c.json({
        accessToken: issued.accessToken,
        expiresAt: issued.expiresAt,
        expiresInSeconds: issued.expiresInSeconds,
        refreshToken: issued.refreshToken,
        refreshExpiresAt: issued.refreshExpiresAt,
      });
    });

    app.post('/api/auth/refresh', async (c) => {
      c.header('cache-control', 'no-store');
      if (!auth.enabled) {
        throw new HttpError(400, 'AUTH_DISABLED', 'authentication is disabled on this server');
      }

      const body = await parseJsonBody(c, refreshSchema, { optional: true });
      const clientIp = auth.clientIpOf(c);

      if (typeof body.refreshToken === 'string' && body.refreshToken !== '') {
        const issued = await auth.refresh({
          refreshToken: body.refreshToken,
          delivery: 'json',
          clientIp,
        });
        return c.json({
          accessToken: issued.accessToken,
          expiresAt: issued.expiresAt,
          expiresInSeconds: issued.expiresInSeconds,
          refreshToken: issued.refreshToken,
          refreshExpiresAt: issued.refreshExpiresAt,
        });
      }

      // Cookie refresh requests must pass strict same-origin CSRF validation.
      auth.enforceSameOrigin(c, { requireHeader: true });
      const cookieToken = getCookie(c, REFRESH_COOKIE_NAME);
      if (!cookieToken) {
        auth.clearAuthCookies(c);
        throw new HttpError(401, 'AUTH_INVALID_REFRESH', 'missing refresh token');
      }

      try {
        const issued = await auth.refresh({
          refreshToken: cookieToken,
          delivery: 'cookie',
          clientIp,
        });
        auth.setAuthCookies(c, issued);
        return c.json({
          accessToken: issued.accessToken,
          expiresAt: issued.expiresAt,
          expiresInSeconds: issued.expiresInSeconds,
        });
      } catch (error) {
        auth.clearAuthCookies(c);
        throw error;
      }
    });

    app.post('/api/auth/logout', async (c) => {
      c.header('cache-control', 'no-store');
      const body = await parseJsonBody(c, refreshSchema, { optional: true });
      const authed = auth.enabled ? await auth.authenticateRequest(c) : null;
      const cookieRt = getCookie(c, REFRESH_COOKIE_NAME);

      // Any cookie credential (access cookie or refresh cookie) must pass
      // same-origin CSRF enforcement, even when a body refresh token is sent:
      // otherwise a same-site page could revoke the cookie-authenticated family.
      const usesCookieAuth = auth.enabled && (authed?.via === 'cookie' || Boolean(cookieRt));
      if (usesCookieAuth) {
        auth.enforceSameOrigin(c, { requireHeader: true });
      }

      await auth.logout({
        ...(body.refreshToken
          ? { refreshToken: body.refreshToken }
          : cookieRt
            ? { refreshToken: cookieRt }
            : {}),
        ...(authed ? { familyId: authed.claims.familyId } : {}),
      });
      auth.clearAuthCookies(c);
      return c.body(null, 204);
    });
  },
};
