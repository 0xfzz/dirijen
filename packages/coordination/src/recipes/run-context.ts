/**
 * Shared recipe bootstrap and deadline policy.
 *
 * Every recipe resolves one injected `now` clock, creates a deadline from
 * named default budgets, and uses the same run bootstrap/close conventions.
 * `Date.now()` is only the fallback clock adapter here, never in a recipe.
 */
import { DEFAULT_RECIPE_TIMEOUTS } from '@dirijen/platform/timeouts';
import type { AttentionOutcome } from '@dirijen/protocol';
import { COORD_ASK_EVENT_TYPES } from '../events.ts';
import {
  CoordError,
  type CoordEvent,
  type CoordMessage,
  type CoordRunState,
  type MessageId,
  type ParticipantId,
  type WaitInput,
  type WaitResult,
} from '../types.ts';
import type { RecipePorts } from './types.ts';

/** Recipe deadlines inherit the shared platform timeout policy defaults. */
export const RECIPE_DEFAULT_TIMEOUTS = DEFAULT_RECIPE_TIMEOUTS;

export interface RecipeClockInput {
  /** Injected wall clock in epoch milliseconds; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface RecipeDeadlineInput extends RecipeClockInput {
  /** Relative deadline budget in ms; defaults to the recipe's policy budget. */
  readonly timeoutMs?: number;
  /** Absolute deadline (epoch ms) taking precedence over `timeoutMs` when set. */
  readonly deadlineAt?: number;
}

export type RecipeNow = () => number;

export function recipeNow(input: RecipeClockInput): RecipeNow {
  return input.now ?? (() => Date.now());
}

export interface RecipeDeadline {
  readonly startedAt: number;
  readonly deadlineAt: number;
  remainingMs(): number;
  expired(): boolean;
}

export function createRecipeDeadline(now: RecipeNow, timeoutMs: number, deadlineAt?: number): RecipeDeadline {
  const startedAt = now();
  const resolvedDeadlineAt = deadlineAt ?? startedAt + timeoutMs;
  return {
    startedAt,
    deadlineAt: resolvedDeadlineAt,
    remainingMs: () => resolvedDeadlineAt - now(),
    expired: () => resolvedDeadlineAt - now() <= 0,
  };
}

/** Resolve a recipe's deadline from configured `deadlineAt`/`timeoutMs` or the policy default. */
export function resolveRecipeDeadline(
  now: RecipeNow,
  input: Pick<RecipeDeadlineInput, 'timeoutMs' | 'deadlineAt'>,
  defaultTimeoutMs: number,
): RecipeDeadline {
  return createRecipeDeadline(now, input.timeoutMs ?? defaultTimeoutMs, input.deadlineAt);
}

export interface StartRecipeRunOptions {
  readonly cwd: string;
  readonly kind: string;
  readonly title?: string;
  readonly rootId?: ParticipantId;
  readonly deadlineAt?: number | null;
  /** Attach a coordinator when no run port exists. Defaults to true. */
  readonly attachFallback?: boolean;
}

export interface StartedRecipeRun {
  readonly rootId?: ParticipantId;
  /** Set only when this recipe created the run row. */
  readonly ownedRunId?: ParticipantId;
}

export async function startRecipeRun(
  ports: RecipePorts,
  opts: StartRecipeRunOptions & { readonly attachFallback: false },
): Promise<StartedRecipeRun>;
export async function startRecipeRun(
  ports: RecipePorts,
  opts: StartRecipeRunOptions,
): Promise<StartedRecipeRun & { readonly rootId: ParticipantId }>;
export async function startRecipeRun(
  ports: RecipePorts,
  opts: StartRecipeRunOptions,
): Promise<StartedRecipeRun> {
  if (opts.rootId !== undefined) {
    return { rootId: opts.rootId };
  }
  if (ports.runs !== undefined) {
    const run = await ports.runs.create({
      cwd: opts.cwd,
      kind: opts.kind,
      ...(opts.title !== undefined ? { title: opts.title } : {}),
      ...(opts.deadlineAt !== undefined ? { deadlineAt: opts.deadlineAt } : {}),
    });
    const rootId = 'rootId' in run ? (run as { readonly rootId: ParticipantId }).rootId : run.id;
    return { rootId, ownedRunId: run.id };
  }
  if (opts.attachFallback === false) return {};
  const rootCoord = await ports.participants.attach({ cwd: opts.cwd, role: 'coordinator' });
  return { rootId: rootCoord.rootId };
}

export async function closeRecipeRun(
  ports: RecipePorts,
  runId: ParticipantId | undefined,
  state: Exclude<CoordRunState, 'active'>,
): Promise<void> {
  if (runId !== undefined && ports.runs !== undefined) {
    await ports.runs.close(runId, state);
  }
}

export async function waitWithinDeadline<T extends { readonly settled: boolean }>(
  deadline: RecipeDeadline,
  timeoutMessage: string,
  wait: (remainingMs: number) => Promise<T>,
): Promise<T> {
  const remainingMs = deadline.remainingMs();
  if (remainingMs <= 0) throw new Error(timeoutMessage);
  const result = await wait(remainingMs);
  if (!result.settled) throw new Error(timeoutMessage);
  return result;
}

export interface RecipeAskHandlers {
  readonly onQuestion?: (question: CoordMessage) => Promise<{ answer: string; detail?: string }>;
  readonly onEscalation?: (escalation: CoordMessage) => Promise<AttentionOutcome | null>;
}

export interface RecipeWaitRequest {
  readonly afterSeq: number;
  readonly rootId: ParticipantId;
  readonly types?: readonly string[];
  readonly subjectId?: string;
  readonly subjectIds?: readonly string[];
  readonly mode?: WaitInput['mode'];
}

function unhandledAskError(event: CoordEvent, messageId: string | undefined): CoordError {
  const isQuestion = event.type === 'message.question';
  const label = isQuestion ? 'question' : 'escalation';
  const target = messageId !== undefined ? ` '${messageId}'` : '';
  return new CoordError(
    'INVALID_STATE',
    `recipe wait interrupted by unanswered ${label}${target}`,
    isQuestion
      ? 'Provide an onQuestion handler or answer the question before continuing the recipe.'
      : 'Provide an onEscalation handler or resolve the escalation before continuing the recipe.',
  );
}

async function handleRecipeAskEvent(
  ports: RecipePorts,
  event: CoordEvent,
  handlers: RecipeAskHandlers,
): Promise<void> {
  const rawMessageId = event.data['messageId'];
  const messageId =
    typeof rawMessageId === 'string' && rawMessageId !== '' ? (rawMessageId as MessageId) : undefined;
  if (messageId === undefined) throw unhandledAskError(event, undefined);
  const message = await ports.mailbox.get(messageId);
  if (message === null) throw unhandledAskError(event, messageId);
  const pending = message.status === 'pending' || message.status === 'delivered';
  if (!pending) return;

  if (event.type === 'message.question') {
    if (handlers.onQuestion === undefined) throw unhandledAskError(event, messageId);
    const reply = await handlers.onQuestion(message);
    try {
      await ports.mailbox.reply(message.id, reply);
    } catch (error) {
      // First answer wins; a concurrent answer already resolved this question.
      if (!(error instanceof CoordError) || error.code !== 'INVALID_STATE') throw error;
    }
    return;
  }

  if (handlers.onEscalation === undefined) throw unhandledAskError(event, messageId);
  const outcome = await handlers.onEscalation(message);
  if (outcome === null) return;
  if (ports.attention === undefined) {
    throw new CoordError(
      'INVALID_STATE',
      `cannot resolve escalation '${messageId}' without an attention port`,
      'Provide ports.attention so recipe escalation handlers can resolve escalations.',
    );
  }
  await ports.attention.resolve(message.id, outcome);
}

async function handleRecipeAskEvents(
  ports: RecipePorts,
  events: readonly CoordEvent[],
  handlers: RecipeAskHandlers,
): Promise<void> {
  for (const event of events) {
    if (event.type !== 'message.question' && event.type !== 'attention.escalated') continue;
    await handleRecipeAskEvent(ports, event, handlers);
  }
}

/**
 * Recipe wait wrapper: always interrupts on ask escalation, fails fast on
 * unhandled asks, and delegates configured handlers before returning the wait
 * result so callers can advance their journal cursor deterministically.
 */
export async function waitForRecipeEvent(
  ports: RecipePorts,
  deadline: RecipeDeadline,
  timeoutMessage: string,
  request: RecipeWaitRequest,
  handlers: RecipeAskHandlers = {},
): Promise<WaitResult> {
  const result = await waitWithinDeadline(deadline, timeoutMessage, (timeoutMs) =>
    ports.wait.wait({
      afterSeq: request.afterSeq,
      rootId: request.rootId,
      ...(request.types !== undefined ? { types: request.types } : {}),
      ...(request.subjectId !== undefined ? { subjectId: request.subjectId } : {}),
      ...(request.subjectIds !== undefined ? { subjectIds: request.subjectIds } : {}),
      ...(request.mode !== undefined ? { mode: request.mode } : {}),
      interruptTypes: COORD_ASK_EVENT_TYPES,
      timeoutMs,
    }),
  );
  await handleRecipeAskEvents(ports, result.events, handlers);
  return result;
}
