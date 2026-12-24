/**
 * DIRECT — exercises `packages/web/src/client/thread/fold.ts`
 * (`createFolder` optimistic local echo + `prompt.submitted` reconciliation).
 *
 * State: `lastCase` selects one of two foreign-submission collision scenarios
 * (`prompt_foreign_id_collision` / `steer_foreign_id_collision`); `caseHolds`
 * records the evaluated result.
 * Bounds: empty seed, one local echo with clientRequestId `req_mine`, then a
 * server `prompt.submitted` or `steer.sent` with the same text and a different
 * clientRequestId `req_other_tab` at the next stream seq (`1`).
 * Properties: both foreign submissions must not reconcile the local bubble
 * (its id differs), and must still be appended as a new server message. The
 * seq-idempotence guard counts only non-local (`msg_*`) messages so a synthetic
 * local seq cannot suppress an authoritative event.
 *
 * Exclusions: attachment-only/synthetic reconciliation (covered by the main
 * `thread-fold.tla.ts`), React/SSE transport, watermark filtering.
 */
import type { StreamItem } from '@dirijen/web-sdk';
import { createFolder } from '../src/client/thread/fold.ts';

type CaseId = 'prompt_foreign_id_collision' | 'steer_foreign_id_collision';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

export const checkLocalEchoCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  const folder = createFolder([]);
  folder.appendLocalUserMessage('s1', 'continue', undefined, 'req_mine');
  folder.apply({
    stream: 'runtime',
    seq: 1,
    at: 1,
    sessionId: 's1',
    event: {
      type: 'prompt.submitted',
      sessionId: 's1',
      turnId: 't1',
      text: 'continue',
      clientRequestId: 'req_other_tab',
    },
  } as unknown as StreamItem);
  const messages = folder.messages();
  caseHolds =
    messages.length === 2 &&
    messages[0]?.id.startsWith('local_') === true &&
    messages[0]?.clientRequestId === 'req_mine' &&
    messages[1]?.id === 'msg_1';
};

export const checkSteerLocalEchoCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  const folder = createFolder([]);
  folder.appendLocalUserMessage('s1', 'continue', undefined, 'req_mine');
  folder.apply({
    stream: 'runtime',
    seq: 1,
    at: 1,
    sessionId: 's1',
    event: {
      type: 'steer.sent',
      sessionId: 's1',
      turnId: 't1',
      text: 'continue',
      clientRequestId: 'req_other_tab',
    },
  } as unknown as StreamItem);
  const messages = folder.messages();
  caseHolds =
    messages.length === 2 &&
    messages[0]?.id.startsWith('local_') === true &&
    messages[0]?.clientRequestId === 'req_mine' &&
    messages[1]?.id === 'msg_1';
};

export const localEchoCasesHold = () => lastCase === 'none' || caseHolds;
