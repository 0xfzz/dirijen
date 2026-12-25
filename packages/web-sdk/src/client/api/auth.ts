import type { AuthStatusResponse, AuthTokenResponse } from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';
import { authStatusDecoder, authTokenResponseDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import { apiCall } from './call.ts';

export interface AuthApi {
  authStatus(): Promise<AuthStatusResponse>;
  login(password: string): Promise<AuthTokenResponse>;
  refreshSession(opts?: { silent?: boolean }): Promise<boolean>;
  logout(): Promise<void>;
  /**
   * Server-issued session id of the current access token (see
   * `HttpTransport.sessionId`); `null` when unauthenticated or the token
   * carries no usable id. Optional so hand-written `WireClient` fixtures
   * stay valid — clients built by `createClient` always provide it.
   */
  sessionId?(): string | null;
}

export function createAuthApi(transport: HttpTransport): AuthApi {
  return {
    authStatus: () =>
      apiCall(transport, { method: 'GET', path: '/api/auth/status', decode: authStatusDecoder }),
    login: async (password) => {
      const issued = await apiCall(transport, {
        method: 'POST',
        path: '/api/auth/login',
        body: { password, tokenDelivery: 'cookie' },
        decode: authTokenResponseDecoder,
      });
      transport.setAccessToken(issued.accessToken, issued.expiresAt);
      return issued;
    },
    refreshSession: (opts) => transport.refreshSession(opts),
    sessionId: () => transport.sessionId(),
    logout: async () => {
      try {
        await apiCall(transport, {
          method: 'POST',
          path: '/api/auth/logout',
          body: {},
          decode: decodeVoid,
        });
      } finally {
        transport.notifyLoggedOut();
      }
    },
  };
}
