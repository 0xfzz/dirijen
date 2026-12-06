import type { AuthStatusResponse, AuthTokenResponse } from '@dirijen/web-sdk';
import type { HttpTransport } from '../runtime/http-transport.ts';

export interface AuthApi {
  authStatus(): Promise<AuthStatusResponse>;
  login(password: string): Promise<AuthTokenResponse>;
  refreshSession(opts?: { silent?: boolean }): Promise<boolean>;
  logout(): Promise<void>;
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
    logout: async () => {
      try {
        await transport.call<void>('POST', '/api/auth/logout', {});
      } finally {
        transport.notifyLoggedOut();
      }
    },
  };
}
