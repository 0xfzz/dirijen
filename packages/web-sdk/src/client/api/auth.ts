import type { AuthStatusResponse, AuthTokenResponse } from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';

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
    authStatus: () => transport.call('GET', '/api/auth/status'),
    login: async (password) => {
      const issued = await transport.call<AuthTokenResponse>('POST', '/api/auth/login', {
        password,
        tokenDelivery: 'cookie',
      });
      transport.setAccessToken(issued.accessToken, issued.expiresAt);
      return issued;
    },
    refreshSession: (opts) => transport.refreshSession(opts),
    sessionId: () => transport.sessionId(),
    logout: async () => {
      try {
        await transport.call<void>('POST', '/api/auth/logout', {});
      } finally {
        transport.notifyLoggedOut();
      }
    },
  };
}
