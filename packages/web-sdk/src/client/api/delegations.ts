/**
 * `/api/coordination/delegations` client: hand a task to an existing chat and
 * follow it.
 */

import type { CreateDelegationRequest, DelegationDto } from '../../contracts/delegation.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';
import { delegationDecoder, delegationsDecoder } from '../runtime/wire-feature-schemas.ts';
import { apiCall } from './call.ts';

export type * from '../../contracts/delegation.ts';

export interface DelegationApi {
  createDelegation(body: CreateDelegationRequest): Promise<{ delegation: DelegationDto }>;
  /** Tasks one chat sent or received, or the newest of every chat; oldest first. */
  delegations(sessionId?: string): Promise<{ delegations: readonly DelegationDto[] }>;
  cancelDelegation(id: string): Promise<{ delegation: DelegationDto }>;
}

export function createDelegationApi(transport: HttpTransport): DelegationApi {
  const base = '/api/coordination/delegations';
  return {
    createDelegation: (body) =>
      apiCall(transport, { method: 'POST', path: base, body, decode: delegationDecoder }),
    delegations: (sessionId) =>
      apiCall(transport, {
        method: 'GET',
        path: base,
        query: sessionId === undefined ? {} : { sessionId },
        decode: delegationsDecoder,
      }),
    cancelDelegation: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `${base}/${encodeURIComponent(id)}/cancel`,
        decode: delegationDecoder,
      }),
  };
}
