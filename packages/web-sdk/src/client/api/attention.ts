import type {
  AttentionAnswerBody,
  AttentionAnswerResponse,
  AttentionFilter,
  AttentionListResponse,
} from '../../contracts/index.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';
import { attentionAnswerDecoder, attentionListDecoder } from '../runtime/wire-core-schemas.ts';

export interface AttentionApi {
  attention(filter?: AttentionFilter): Promise<AttentionListResponse>;
  answerAttention(requestId: string, body: AttentionAnswerBody): Promise<AttentionAnswerResponse>;
}

export function createAttentionApi(transport: HttpTransport): AttentionApi {
  return {
    attention: (filter = {}) =>
      transport.call(
        'GET',
        `/api/attention${query({
          sessionId: filter.sessionId,
          kind: filter.kind,
          pending: filter.pending,
        })}`,
        undefined,
        undefined,
        { decode: attentionListDecoder },
      ),
    answerAttention: (requestId, body) =>
      transport.call('POST', `/api/attention/${enc(requestId)}/answer`, body, undefined, {
        decode: attentionAnswerDecoder,
      }),
  };
}
