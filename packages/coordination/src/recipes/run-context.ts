/**
 * Shared recipe bootstrap and deadline policy.
 *
 * Every recipe resolves one injected `now` clock, creates a deadline from
 * named default budgets, and uses the same run bootstrap/close conventions.
 * `Date.now()` is only the fallback clock adapter here, never in a recipe.
 */
import { DEFAULT_RECIPE_TIMEOUTS } from '@dirijen/platform/timeouts';
import type { CoordRunState, ParticipantId } from '../types.ts';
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
