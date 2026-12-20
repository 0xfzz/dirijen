/**
 * Frames that arrive FROM the agent while a turn is running.
 *
 * Three kinds, each handled by one small function:
 *   - a response        -> settles the request that caused it (the RPC client)
 *   - a permission ask  -> the attention channel; ALWAYS answered, never left hanging
 *   - a notification    -> mapped onto events and queued for the turn loop
 */

import { obj } from '@dirijen/harness-kit';
import type {
  AdapterCtx,
  AgentEvent,
  AttentionOutcome,
  AttentionRequestDraft,
  ConfigOption,
  RunOptions,
} from '@dirijen/protocol/adapter';
import { Cause, Effect, Fiber } from 'effect';
import type { ElicitationSpec, SubagentChannelSpec } from '../spec.ts';
import { decodeRpcEnvelope } from './envelope.ts';
import {
  type AcpPermissionFields,
  type AcpQuestion,
  draftFromPermissionRequest,
  ELICITATION_METHOD,
  elicitationResult,
  optionForOutcome,
} from './protocol.ts';
import type { RpcClient } from './rpc.ts';
import { eventsFromUpdate, type UpdateMarker } from './updates.ts';

export interface InboundOptions {
  /**
   * The attention channel of the turn running now, read when a request arrives. A
   * long-lived session changes it every turn; between turns it is `undefined`.
   */
  attention: () => RunOptions['attention'] | undefined;
  question?: AcpQuestion | null;
  permissionFields?: AcpPermissionFields;
  /** Vendor update vocabulary, applied on top of ACP's own `session/update` handlers. */
  markers?: UpdateMarker[];
  /** A child-session channel, when the harness reports subagents outside `session/update`. */
  subagents?: SubagentChannelSpec;
  /** A form channel, when the harness asks the client to fill one. */
  elicitations?: Pick<ElicitationSpec, 'ask'>;
  /** The spec's config-option mapper, for `config_options_update` frames. */
  mapConfigOptions?: (source: unknown) => ConfigOption[];
  /** Called with each `session/update` payload after its events have been emitted. */
  onTaskUpdate?: (update: Record<string, unknown>) => void;
  log?: AdapterCtx['log'];
}

type NativeOptions = Array<{ optionId: string; kind: string }>;

/** The deny option: a reject kind, else the LAST option (ACP puts deny last). */
const refusalOption = (native: NativeOptions): string =>
  (native.find((o) => o.kind.startsWith('reject')) ?? native.at(-1))?.optionId ?? 'deny';

/**
 * Fold several vendor markers into the one hook `eventsFromUpdate` takes.
 *
 * `null` from every marker means no vendor recognised the frame, so the generic
 * `raw` fallback still applies. A marker returning `[]` HAS recognised the
 * frame ("recognised, ignore"), so that verdict survives composition too —
 * collapsing it to `null` would resurrect the `raw` it meant to suppress.
 */
function composeMarkers(
  markers: UpdateMarker[] | undefined,
  log?: AdapterCtx['log'],
): UpdateMarker | undefined {
  if (!markers || markers.length === 0) return undefined;
  return (update) => {
    const out: AgentEvent[] = [];
    let recognised = false;
    for (const marker of markers) {
      // A throwing marker loses only its own verdict, never the pump: the
      // frame falls back to the generic handlers (or `raw`) without it.
      let events: AgentEvent[] | null = null;
      try {
        events = marker(update);
      } catch (error) {
        log?.debug({ msg: 'acp update marker failed', error: String(error) });
      }
      if (events !== null) recognised = true;
      out.push(...(events ?? []));
    }
    return recognised ? out : null;
  };
}

/**
 * The event kinds whose contract carries an `agentId`.
 *
 * A child-session frame's `agentId` is stamped onto exactly these by the
 * transport, so a wrapper mapping a child frame never has to tag its own
 * events — the frame's owner is a transport fact, not a wrapper per-event one.
 */
const AGENT_ID_EVENT_TYPES = new Set<string>([
  'text.delta',
  'thinking.delta',
  'tool.call',
  'tool.progress',
  'tool.result',
  'diff',
  'task.started',
  'subagent.started',
  'subagent.finished',
]);

const withAgentId = (event: AgentEvent, agentId: string): AgentEvent =>
  AGENT_ID_EVENT_TYPES.has(event.type) ? ({ ...event, agentId } as AgentEvent) : event;

export type InboundHandler = ((message: unknown) => Promise<void>) & {
  /** Cancel and await fire-and-forget question dispatches owned by this handler. */
  close(): Promise<void>;
};

export function createInboundHandler(
  rpc: RpcClient,
  opts: InboundOptions,
  emit: (event: AgentEvent) => void,
): InboundHandler {
  const dispatchFibers = new Set<Fiber.Fiber<void>>();
  let closed = false;
  const answerPermission = (id: string | number, optionId: string): void =>
    rpc.respond(id, { outcome: { outcome: 'selected', optionId } });

  const marker = composeMarkers(opts.markers, opts.log);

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
    const update = obj(obj(params)?.['update']);

    // A decision question is declared by the HARNESS, not assumed by the transport:
    // its spec supplies the predicate and field paths, so a second harness needs
    // data, not a code change.
    const draft = opts.question?.map(update);
    if (draft) {
      const attention = opts.attention();
      const onRequest = attention?.onRequest;
      if (onRequest) {
        if (closed) return;
        // Turn-ending question asks resolve asynchronously via the next turn; the
        // dispatch is a supervised, tracked Effect fiber that logs failures and is
        // cancelled when the session/transport closes.
        let fiber!: Fiber.Fiber<void>;
        fiber = Effect.runFork(
          Effect.tryPromise({
            try: () => onRequest(draft),
            catch: (error) => error,
          }).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                opts.log?.debug({
                  msg: 'acp question dispatch failed',
                  error: String(Cause.squash(cause)),
                });
              }
              return Effect.void;
            }),
            Effect.ensuring(
              Effect.sync(() => {
                dispatchFibers.delete(fiber);
              }),
            ),
          ),
        );
        dispatchFibers.add(fiber);
      } else {
        emit({ type: 'raw', transport: 'acp', payload: update });
      }
      return;
    }
    for (const event of eventsFromUpdate(update, marker, opts.mapConfigOptions)) emit(event);
    if (update) opts.onTaskUpdate?.(update);
  };

  /**
   * A child session's frame, on the harness's own notification method.
   *
   * A throwing mapper loses the frame, never the pump: the stdout loop is the
   * session's lifeline, and one bad frame must not reject every pending RPC.
   */
  const onSubagentFrame = (params: unknown): void => {
    const channel = opts.subagents;
    if (!channel) return;
    let frame: ReturnType<NonNullable<InboundOptions['subagents']>['frame']>;
    try {
      frame = channel.frame(params);
    } catch (error) {
      opts.log?.debug({ msg: 'acp subagent frame mapping failed', error: String(error) });
      return;
    }
    if (!frame) return;
    for (const event of frame.events) emit(withAgentId(event, frame.agentId));
    const nested = obj(obj(params)?.['update']);
    if (nested) opts.onTaskUpdate?.(nested);
  };

  /**
   * A form request: the agent is waiting for values, in place.
   *
   * Answered ALWAYS, on every path — the harness is blocked on it, so silence
   * would hang the turn. No ask mapping, a throwing one, no attention channel,
   * or a refusal all mean the same thing to the agent: cancel.
   */
  const onElicitation = async (id: string | number, params: unknown): Promise<void> => {
    let ask: AttentionRequestDraft | null = null;
    try {
      ask = opts.elicitations?.ask(params) ?? null;
    } catch (error) {
      opts.log?.debug({ msg: 'acp elicitation mapping failed', error: String(error) });
    }
    const attention = opts.attention();
    if (!ask || !attention?.onRequest) return rpc.respond(id, elicitationResult({ type: 'cancelled' }));

    let outcome: AttentionOutcome;
    try {
      outcome = await attention.onRequest(ask);
    } catch {
      outcome = { type: 'cancelled' };
    }
    rpc.respond(id, elicitationResult(outcome));
  };

  const handler = (async (input: unknown) => {
    const message = decodeRpcEnvelope(input);
    if (!message) return;
    if (rpc.settle(message)) return;
    if (message.method === 'session/request_permission' && message.id !== undefined) {
      return onPermissionRequest(message.id, message.params);
    }
    if (message.method === 'session/update') return onUpdate(message.params);
    // A child channel is a notification method; a REQUEST on it falls through
    // to the generic empty reply below rather than hanging its caller.
    if (opts.subagents && message.method === opts.subagents.method && message.id === undefined) {
      return onSubagentFrame(message.params);
    }
    // Answered even when this wrapper declared no form channel: the agent is
    // blocked on a reply, and `{}` is not one it can read — cancel is.
    if (message.method === ELICITATION_METHOD && message.id !== undefined) {
      return onElicitation(message.id, message.params);
    }
    // Any other agent→client request: answer empty and keep going.
    if (message.method && message.id !== undefined) rpc.respond(message.id, {});
  }) as InboundHandler;
  handler.close = async () => {
    closed = true;
    const fibers = [...dispatchFibers];
    for (const fiber of fibers) fiber.interruptUnsafe();
    await Promise.all(
      fibers.map((fiber) =>
        Effect.runPromise(Fiber.interrupt(fiber)).catch((error: unknown) => {
          opts.log?.debug({
            msg: 'acp question dispatch interrupt failed',
            error: String(error),
          });
        }),
      ),
    );
    dispatchFibers.clear();
  };
  return handler;
}
