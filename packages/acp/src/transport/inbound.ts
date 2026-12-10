/**
 * Frames that arrive FROM the agent while a turn is running.
 *
 * Three kinds, each handled by one small function:
 *   - a response        -> settles the request that caused it (the RPC client)
 *   - a permission ask  -> the attention channel; ALWAYS answered, never left hanging
 *   - a notification    -> mapped onto events and queued for the turn loop
 */

import type { AgentEvent, AttentionOutcome, CoreCtx, RunOptions } from '@dirijen/core/adapter';
import { obj } from '@dirijen/exec';
import {
  type AcpPermissionFields,
  type AcpQuestion,
  type CompactionMarker,
  draftFromPermissionRequest,
  eventsFromUpdate,
  optionForOutcome,
  type RpcMessage,
} from './protocol.ts';
import type { RpcClient } from './rpc.ts';

export interface InboundOptions {
  /**
   * The attention channel of the turn running now, read when a request arrives. A
   * long-lived session changes it every turn; between turns it is `undefined`.
   */
  attention: () => RunOptions['attention'] | undefined;
  question?: AcpQuestion | null;
  permissionFields?: AcpPermissionFields;
  compactionMarker?: CompactionMarker;
  log?: CoreCtx['log'];
}

type NativeOptions = Array<{ optionId: string; kind: string }>;

/** The deny option: a reject kind, else the LAST option (ACP puts deny last). */
const refusalOption = (native: NativeOptions): string =>
  (native.find((o) => o.kind.startsWith('reject')) ?? native.at(-1))?.optionId ?? 'deny';

export function createInboundHandler(
  rpc: RpcClient,
  opts: InboundOptions,
  emit: (event: AgentEvent) => void,
): (message: RpcMessage) => Promise<void> {
  const answerPermission = (id: string | number, optionId: string): void =>
    rpc.respond(id, { outcome: { outcome: 'selected', optionId } });

  const onPermissionRequest = async (id: string | number, params: unknown): Promise<void> => {
    const { draft, nativeOptions } = draftFromPermissionRequest(params, opts.permissionFields);

    // Nobody can answer: never hang (ch. 9 §9.3). Refuse explicitly.
    const attention = opts.attention();
    if (!attention?.onRequest) return answerPermission(id, refusalOption(nativeOptions));

    // The request is published BEFORE the answer is awaited, so a UI can render it.
    let outcome: AttentionOutcome;
    try {
      outcome = await attention.onRequest(draft);
    } catch {
      outcome = { type: 'selected', optionId: refusalOption(nativeOptions) };
    }
    answerPermission(id, optionForOutcome(outcome, nativeOptions).optionId);
  };

  const onUpdate = (params: unknown): void => {
    const update = obj(obj(params)?.update);

    // A decision question is declared by the HARNESS, not assumed by the transport:
    // its spec supplies the predicate and field paths, so a second harness needs
    // data, not a code change.
    const draft = opts.question?.map(update);
    if (draft) {
      const attention = opts.attention();
      if (attention?.onRequest) {
        // Turn-ending question asks resolve asynchronously via the next turn; log
        // any dispatch error instead of dropping it silently.
        void attention.onRequest(draft).catch((error: unknown) => {
          opts.log?.debug({ msg: 'acp question dispatch failed', error: String(error) });
        });
      } else {
        emit({ type: 'raw', transport: 'acp', payload: update });
      }
      return;
    }
    for (const event of eventsFromUpdate(update, opts.compactionMarker)) emit(event);
  };

  return async (message) => {
    if (rpc.settle(message)) return;
    if (message.method === 'session/request_permission' && message.id !== undefined) {
      return onPermissionRequest(message.id, message.params);
    }
    if (message.method === 'session/update') return onUpdate(message.params);
    // Any other agent→client request: answer empty and keep going.
    if (message.method && message.id !== undefined) rpc.respond(message.id, {});
  };
}
