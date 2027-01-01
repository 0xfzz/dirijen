import { createContext, type ReactNode, useContext } from 'react';
import {
  type CountdownState,
  countdownFrom,
  type NowOptions,
  type NowScheduler,
  useExpiryCountdown,
} from '../thread/use-now.ts';

interface AttentionClockValue {
  readonly now: number;
  readonly expiresAt: number | undefined;
}

const AttentionClockContext = createContext<AttentionClockValue | null>(null);

/**
 * True while the frame's countdown badge is on screen. Footer and note text
 * then stays silent about the deadline, so a card never states it twice.
 */
export const AttentionCountdownBadgeContext = createContext(false);

export interface AttentionClockProviderProps {
  readonly expiresAt?: number | undefined;
  readonly now?: number | undefined;
  readonly clock?: (() => number) | undefined;
  readonly scheduler?: NowScheduler | undefined;
  readonly intervalMs?: number | undefined;
  readonly children?: ReactNode | undefined;
}

/**
 * Owns the single clock tick for an attention card subtree. A nested provider
 * covering the same deadline yields to its parent, so a card rendered through
 * dispatcher, inline wrapper and frame still runs exactly one interval.
 */
export function AttentionClockProvider({
  expiresAt,
  now,
  clock,
  scheduler,
  intervalMs,
  children,
}: AttentionClockProviderProps) {
  const parent = useContext(AttentionClockContext);
  const covered = parent !== null && parent.expiresAt === expiresAt;
  const options: NowOptions = {
    ...(now !== undefined ? { now } : {}),
    ...(clock !== undefined ? { clock } : {}),
    ...(scheduler !== undefined ? { scheduler } : {}),
    ...(intervalMs !== undefined ? { intervalMs } : {}),
  };
  const countdown = useExpiryCountdown(covered || expiresAt === undefined ? {} : { expiresAt }, options);
  if (covered) return <>{children}</>;
  return (
    <AttentionClockContext.Provider value={{ now: countdown.now, expiresAt }}>
      {children}
    </AttentionClockContext.Provider>
  );
}

/**
 * Countdown for an attention component. Uses the card-level provider clock when
 * present (unless the caller supplied an explicit fixed `now`), otherwise owns
 * one fallback ticker for standalone renders.
 */
export function useAttentionCountdown(
  expiresAt: number | undefined,
  options: NowOptions = {},
): CountdownState {
  const context = useContext(AttentionClockContext);
  const usesContext = context !== null && options.now === undefined;
  const own = useExpiryCountdown(
    !usesContext && expiresAt !== undefined ? { expiresAt } : {},
    usesContext ? {} : options,
  );
  if (usesContext) return countdownFrom(expiresAt, context.now);
  return own;
}
