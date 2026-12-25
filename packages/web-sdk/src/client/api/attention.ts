import type {
  AttentionAnswerBody,
  AttentionAnswerResponse,
  AttentionFilter,
  AttentionListResponse,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import { attentionAnswerDecoder, attentionListDecoder } from '../runtime/wire-core-schemas.ts';
import { apiCall } from './call.ts';

export interface AttentionApi {
  attention(filter?: AttentionFilter): Promise<AttentionListResponse>;
  answerAttention(requestId: string, body: AttentionAnswerBody): Promise<AttentionAnswerResponse>;
}

export function createAttentionApi(transport: HttpTransport): AttentionApi {
  return {
    attention: (filter = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/attention',
        query: {
          sessionId: filter.sessionId,
          kind: filter.kind,
          pending: filter.pending,
        },
        decode: attentionListDecoder,
      }),
    answerAttention: (requestId, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/attention/${enc(requestId)}/answer`,
        body,
        decode: attentionAnswerDecoder,
      }),
  };
}
