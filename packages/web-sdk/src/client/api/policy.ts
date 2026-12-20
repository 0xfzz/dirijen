import type { PolicyExplainResponse, PolicyIntent, PolicyLoadBody } from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';
import { policyDecisionDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';

export interface PolicyApi {
  policyExplain(intent: PolicyIntent): Promise<PolicyExplainResponse>;
  addPolicy(rules: unknown[]): Promise<void>;
  loadPolicy(body: PolicyLoadBody): Promise<void>;
}

export function createPolicyApi(transport: HttpTransport): PolicyApi {
  return {
    policyExplain: (intent) =>
      transport.call('POST', '/api/policy/explain', intent, undefined, { decode: policyDecisionDecoder }),
    addPolicy: (rules) => transport.call('POST', '/api/policy', rules, undefined, { decode: decodeVoid }),
    loadPolicy: (body) => transport.call('POST', '/api/policy/load', body, undefined, { decode: decodeVoid }),
  };
}
