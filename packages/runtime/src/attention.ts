/**
 * The attention router (ch. 9 §9.5).
 *
 * An answer is a privileged action that can authorise destructive work, so it is
 * treated with the same care as a job dispatch:
 *
 *   1. **Idempotent** — first answer wins; repeats return `already_answered`.
 *   2. **Generation-guarded** — a stale answer is rejected, never applied, so a
 *      late answer cannot authorise work in a restarted session.
 *   3. **First consumer wins** — many may observe; one settles it.
 *   4. **An agent can never answer its own request.**
 *   5. **Answers are never inferred** — no heuristics, no model-decides.
 *   6. **Untrusted text is never an answer.**
 */

import type {
  Acceptance,
  AdapterCtx,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  AttentionRequestDraft,
  PendingAttention,
} from '@dirijen/protocol';
import { Clock, Context, Deferred, Duration, Effect } from 'effect';
import type { Bus } from './bus.ts';
import type { PolicyEngine } from './policy.ts';
import { bindOutcome, intentFrom, noAnswerOutcome } from './policy.ts';
import { createSessionEventJournal } from './sessions/session/event-journal.ts';
import type { Store } from './store.ts';

/** Where an answer came from. `session:<id>` is a harness answering itself. */
export type AnswerOrigin = 'consumer' | 'policy' | 'timeout' | `session:${string}`;

/**
 * Add a request id to `session.pendingAttention` without duplicates.
 * Single owner helper for mirroring a `phase: 'pending'` record onto its session.
 */
export {
  addPendingAttention,
  expirePendingAttention,
  removePendingAttention,
  syncPendingAttention,
} from './attention/session-sync.ts';

export interface RaiseInput {
  sessionId: string;
  generation: number;
  adapterId: string;
  parentSessionId: string | null;
  /** Built by the adapter; core assigns id, sessionId, generation, createdAt. */
  draft: AttentionRequestDraft;
}

export interface AwaitOptions {
  signal?: AbortSignal;
  onNoAnswer: 'deny' | 'cancel' | 'defer' | 'allow_once';
  timeoutMs?: number;
  /** Is anyone able to answer? `false` applies `onNoAnswer` at once (§9.3). */
  interactive: boolean;
  /** Session is in `bypass` mode: auto-approve `permission` requests when no explicit policy rule overrides them. */
  bypassPermission?: boolean;
  intentExtra?: { agent?: string; tool?: string; command?: string; path?: string };
}

export interface AttentionRouter {
  raise(input: RaiseInput): AttentionRequest;
  answer(
    sessionId: string,
    requestId: string,
    generation: number,
    outcome: AttentionOutcome,
    origin?: AnswerOrigin,
  ): Acceptance;
  /** The intercept path: block until answered, timed out, or cancelled. */
  awaitAnswer(requestId: string, opts: AwaitOptions): Promise<AttentionOutcome>;
  get(requestId: string): PendingAttention | undefined;
  pending(sessionId?: string): AttentionRequest[];
  list(filter?: AttentionFilter): AttentionRequest[];
  /** Pending requests die with their process — never replayed (§9.8). */
  expireSession(sessionId: string, reason?: string): void;
  expireAllPending(reason: string): void;
  /** Abandon a waiter (turn cancelled). Records `cancelled`. */
  release(requestId: string, outcome?: AttentionOutcome): void;
  /** Set by the runtime so sessions can drop settled requests. */
  onSettled: ((record: PendingAttention) => void) | null;
}

export interface RouterOptions {
  ctx: AdapterCtx;
  store: Store;
  bus: Bus;
  policy: PolicyEngine;
  /** Prefix for generated request ids, for readability in logs. */
  idPrefix?: string;
  /** Optional Effect clock; tests use TestClock. */
  clock?: Clock.Clock;
}

export function createAttentionRouter(opts: RouterOptions): AttentionRouter {
  const { ctx, store, bus, policy } = opts;
  const journal = createSessionEventJournal({ bus });
  const prefix = opts.idPrefix ?? 'att';
  const effectContext = opts.clock === undefined ? undefined : Context.make(Clock.Clock, opts.clock);
  const runPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    effectContext === undefined ? Effect.runPromise(effect) : Effect.runPromiseWith(effectContext)(effect);

  let counter = 0;
  // Ids must not collide with anything restored from a previous run.
  for (const session of store.allSessions()) {
    for (const record of store.sessionRequests(session.id)) {
      const n = Number(record.request.id.split('_').pop());
      if (Number.isFinite(n) && n > counter) counter = n;
    }
  }

  interface Waiter {
    readonly deferred: Deferred.Deferred<AttentionOutcome>;
  }
  const waiters = new Map<string, Waiter>();

  const settleWaiter = (requestId: string, outcome: AttentionOutcome): void => {
    const waiter = waiters.get(requestId);
    if (!waiter) return;
    waiters.delete(requestId);
    Deferred.doneUnsafe(waiter.deferred, Effect.succeed(outcome));
  };

  const router: AttentionRouter = {
    onSettled: null,

    raise(input) {
      counter += 1;
      const request: AttentionRequest = {
        ...input.draft,
        id: input.draft.id ?? `${prefix}_${counter}`,
        sessionId: input.sessionId,
        generation: input.generation,
        createdAt: ctx.clock.now(),
        canDefer: input.draft.canDefer ?? false,
      } as AttentionRequest;

      store.putRequest({ request, phase: 'pending' });
      journal.publishAgent({
        session: store.getSession(input.sessionId),
        sessionId: input.sessionId,
        adapterId: input.adapterId,
        parentSessionId: input.parentSessionId,
        event: { type: 'permission.request', request },
      });
      ctx.log.debug({ msg: 'attention raised', id: request.id, kind: request.kind });
      return request;
    },

    answer(sessionId, requestId, generation, outcome, origin = 'consumer') {
      const record = store.getRequest(requestId);
      if (!record) return 'unknown_request';
      if (record.request.sessionId !== sessionId) return 'unknown_request';

      // Rule 4: the agent can never answer its own request.
      if (origin.startsWith('session:')) {
        const originator = origin.slice('session:'.length);
        if (originator === sessionId) {
          ctx.log.warn({
            msg: 'rejected an answer originating inside the requesting session',
            requestId,
            originator,
          });
          return 'not_permitted';
        }
      }

      // Rule 2: a late answer must not authorise work in a restarted session.
      if (generation !== record.request.generation) return 'stale_generation';

      // Rule 1: first answer wins.
      if (record.phase === 'answered') return 'already_answered';
      if (record.phase === 'expired') return 'expired';

      record.phase = 'answered';
      record.outcome = outcome;
      record.answeredAt = ctx.clock.now();
      record.answeredBy = origin;
      store.putRequest(record);

      // "Allow for this session" is a rule scoped to the session, so core enforces it
      // whatever the harness does or does not remember.
      if (outcome.type === 'selected') {
        const chosen = record.request.options?.find((option) => option.id === outcome.optionId);
        if (chosen?.kind === 'allow_session') {
          const tool = record.request.meta?.tool;
          policy.add([
            {
              match: { sessionId, kind: record.request.kind, ...(tool ? { tool } : {}) },
              action: 'allow_once',
            },
          ]);
        }
      }

      bus.publishRuntime(
        { type: 'attention.answered', sessionId, requestId, outcome, by: origin },
        sessionId,
      );
      router.onSettled?.(record);
      settleWaiter(requestId, outcome);
      return 'accepted';
    },

    async awaitAnswer(requestId, o) {
      const record = store.getRequest(requestId);
      if (!record) return { type: 'cancelled' };
      if (record.phase !== 'pending') return record.outcome ?? { type: 'cancelled' };

      // 1. A policy rule answers without a human.
      const intent = intentFrom(record.request, {
        ...(record.request.meta ?? {}),
        ...(o.intentExtra ?? {}),
      });
      const decision = policy.explain(intent);
      if (decision.rule !== null) {
        const outcome = bindOutcome(decision.action, record.request);
        ctx.log.info({
          msg: 'policy answered attention',
          requestId,
          action: decision.action,
          matched: decision.rule.match,
        });
        router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'policy');
        return outcome;
      }

      // 1b. Bypass permission mode auto-approves permission requests without blocking.
      if (o.bypassPermission === true && record.request.kind === 'permission') {
        const outcome = bindOutcome('allow_always', record.request);
        ctx.log.info({ msg: 'bypass mode auto-approved permission', requestId });
        router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'policy');
        return outcome;
      }

      // 2. Nobody is able to answer: never hang (§9.3). Apply onNoAnswer now.
      if (!o.interactive && o.timeoutMs === undefined) {
        const outcome = noAnswerOutcome(o.onNoAnswer, record.request);
        ctx.log.info({
          msg: 'no answerer; applying onNoAnswer',
          requestId,
          policy: o.onNoAnswer,
        });
        router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'timeout');
        return outcome;
      }

      // 3. A turn-ending ask is not waited on: the harness has already finished
      //    the turn, so blocking here would hang until the timeout. The request
      //    stays pending (a UI should still show it); the answer becomes the next
      //    turn instead of a reply inside this one.
      if (record.request.behaviour === 'turn-ending') {
        return { type: 'deferred' };
      }

      // 4. Wait. A UI answers via `attention.answer()`.
      const deferred = Deferred.makeUnsafe<AttentionOutcome>();
      const waiter: Waiter = { deferred };
      waiters.set(requestId, waiter);

      const currentOutcome = (): AttentionOutcome | undefined => {
        const current = store.getRequest(requestId);
        return current && current.phase !== 'pending'
          ? (current.outcome ?? { type: 'cancelled' })
          : undefined;
      };
      const cancelOnAbort = (): AttentionOutcome => {
        const existing = currentOutcome();
        if (existing !== undefined) return existing;
        const outcome: AttentionOutcome = { type: 'cancelled' };
        router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'timeout');
        return outcome;
      };
      const expireOnTimeout = (): AttentionOutcome => {
        const existing = currentOutcome();
        if (existing !== undefined) return existing;
        const outcome = noAnswerOutcome(o.onNoAnswer, record.request);
        ctx.log.info({ msg: 'attention timed out', requestId, ms: o.timeoutMs });
        router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'timeout');
        return outcome;
      };

      let wait: Effect.Effect<AttentionOutcome> = Deferred.await(deferred);
      if (o.signal) {
        if (o.signal.aborted) {
          waiters.delete(requestId);
          return cancelOnAbort();
        }
        wait = Effect.raceFirst(
          wait,
          Effect.callback<AttentionOutcome>((resume) => {
            const onAbort = (): void => {
              resume(Effect.sync(cancelOnAbort));
            };
            o.signal?.addEventListener('abort', onAbort, { once: true });
            return Effect.sync(() => o.signal?.removeEventListener('abort', onAbort));
          }),
        );
      }
      if (o.timeoutMs !== undefined && o.timeoutMs > 0) {
        wait = wait.pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(o.timeoutMs),
            orElse: () => Effect.sync(expireOnTimeout),
          }),
        );
      }
      const cleanup = Effect.sync(() => {
        if (waiters.get(requestId) === waiter) waiters.delete(requestId);
      });
      return await runPromise(wait.pipe(Effect.ensuring(cleanup)));
    },

    get: (requestId) => store.getRequest(requestId),

    pending(sessionId) {
      const all = sessionId
        ? store.sessionRequests(sessionId)
        : store.allSessions().flatMap((s) => store.sessionRequests(s.id));
      return all.filter((r) => r.phase === 'pending').map((r) => r.request);
    },

    list(filter = {}) {
      const wantPending = filter.pending ?? true;
      const domains: PendingAttention[] = [];
      for (const session of store.allSessions()) domains.push(...store.sessionRequests(session.id));
      return domains
        .filter((r) => (wantPending ? r.phase === 'pending' : true))
        .filter((r) => (filter.sessionId ? r.request.sessionId === filter.sessionId : true))
        .filter((r) => (filter.kind ? r.request.kind === filter.kind : true))
        .sort((a, b) => a.request.createdAt - b.request.createdAt)
        .map((r) => r.request);
    },

    expireSession(sessionId, reason = 'harness restarted') {
      for (const record of store.sessionRequests(sessionId)) {
        if (record.phase !== 'pending') continue;
        record.phase = 'expired';
        store.putRequest(record);
        bus.publishRuntime({ type: 'attention.expired', sessionId, requestId: record.request.id }, sessionId);
        router.onSettled?.(record);
        settleWaiter(record.request.id, { type: 'cancelled' });
        ctx.log.warn({ msg: 'attention expired', id: record.request.id, reason });
      }
    },

    expireAllPending(reason) {
      for (const session of store.allSessions()) router.expireSession(session.id, reason);
    },

    release(requestId, outcome = { type: 'cancelled' }) {
      const record = store.getRequest(requestId);
      if (record?.phase !== 'pending') {
        settleWaiter(requestId, outcome);
        return;
      }
      router.answer(record.request.sessionId, requestId, record.request.generation, outcome, 'timeout');
    },
  };

  return router;
}
