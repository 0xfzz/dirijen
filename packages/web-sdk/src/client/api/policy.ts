import type { PolicyExplainResponse, PolicyIntent, PolicyLoadBody } from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';
import { policyDecisionDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import { apiCall } from './call.ts';

export interface PolicyApi {
  policyExplain(intent: PolicyIntent): Promise<PolicyExplainResponse>;
  addPolicy(rules: unknown[]): Promise<void>;
  loadPolicy(body: PolicyLoadBody): Promise<void>;
}

export function createPolicyApi(transport: HttpTransport): PolicyApi {
  return {
    policyExplain: (intent) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/policy/explain',
        body: intent,
        decode: policyDecisionDecoder,
      }),
    addPolicy: (rules) =>
      apiCall(transport, { method: 'POST', path: '/api/policy', body: rules, decode: decodeVoid }),
    loadPolicy: (body) =>
      apiCall(transport, { method: 'POST', path: '/api/policy/load', body, decode: decodeVoid }),
  };
}
