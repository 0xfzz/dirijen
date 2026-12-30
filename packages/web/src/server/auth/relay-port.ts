/**
 * P3-1 strategic hook: transport-agnostic auth-token exchange port for future
 * end-to-end encrypted remote relays.
 *
 * The local web server remains transport-agnostic (`FetchWire`); a relay
 * adapter plugs in here to exchange short-lived pairing/relay credentials for
 * local session tokens without coupling auth routes to a specific relay vendor.
 */

export interface RelayExchangeRequest {
  readonly assertion: string;
  readonly clientId: string;
  readonly scope?: readonly string[];
}

export interface RelayExchangeResult {
  readonly sessionToken: string;
  readonly expiresAt: number;
  readonly relayId: string;
}

export interface RelayAuthPort {
  readonly id: string;
  readonly enabled: boolean;
  exchangeToken(request: RelayExchangeRequest): Promise<RelayExchangeResult>;
  revokeSession(relayId: string): Promise<void>;
}

/** Fail-closed default used when no remote relay adapter is configured. */
export const disabledRelayAuthPort: RelayAuthPort = {
  id: 'disabled',
  enabled: false,
  async exchangeToken() {
    throw new Error('remote relay auth is not configured on this host');
  },
  async revokeSession() {
    // No remote relay sessions exist when disabled.
  },
};
