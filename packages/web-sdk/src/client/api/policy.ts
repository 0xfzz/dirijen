import type { PolicyExplainResponse, PolicyIntent, PolicyLoadBody } from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';

export interface PolicyApi {
  policyExplain(intent: PolicyIntent): Promise<PolicyExplainResponse>;
  addPolicy(rules: unknown[]): Promise<void>;
  loadPolicy(body: PolicyLoadBody): Promise<void>;
}

export function createPolicyApi(transport: HttpTransport): PolicyApi {
  return {
    policyExplain: (intent) => transport.call('POST', '/api/policy/explain', intent),
    addPolicy: (rules) => transport.call('POST', '/api/policy', rules),
    loadPolicy: (body) => transport.call('POST', '/api/policy/load', body),
  };
}
