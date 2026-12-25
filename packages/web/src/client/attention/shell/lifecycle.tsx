import type { AttentionRequest } from '@dirijen/web-sdk';
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { AttentionGates } from '../capabilities.ts';
import { gatesFor } from '../capabilities.ts';
import { useAttentionCountdown } from '../clock.tsx';
import { formatRemaining } from './format.ts';

/**
 * `behaviour` is a fact about the harness, not a preference: `turn-ending` means
 * the agent already finished and the answer is the *next* turn, so the wording
 * must not promise that the current turn resumes.
 */
export function BehaviourNote({ request }: { request: AttentionRequest }) {
  if (request.behaviour === 'turn-ending') {
    return (
      <p className="text-ui-xs text-foreground">
        The agent has finished this turn.{' '}
        <strong className="font-medium">Your answer starts the next turn</strong> — it does not resume this
        one.
      </p>
    );
  }
  return (
    <p className="text-ui-xs text-muted-foreground">
      The turn is paused here. Your answer resumes it in place.
    </p>
  );
}

/**
 * The no-hang guarantee (ch. 9 §9.3, PLAN §8): an unanswered request denies by
 * default and the turn has a bounded timeout, so waiting can never wedge a turn.
 */
export function NoAnswerNote({ request }: { request: AttentionRequest }) {
  return (
    <p className="text-ui-xs text-muted-foreground">
      If nobody answers, this is <strong className="font-medium text-foreground">denied by default</strong> —
      the turn's timeout bounds the wait, so it never hangs.
      {request.canDefer ? ' You can also defer — the turn carries on without a decision.' : ''}
    </p>
  );
}

/** Expiry, stated honestly: a past `expiresAt` reads as expired, not pending. */
export function ExpiryNote({ request, now }: { request: AttentionRequest; now?: number }) {
  const { expired, seconds } = useAttentionCountdown(request.expiresAt, now === undefined ? {} : { now });
  if (request.expiresAt === undefined) return null;
  if (expired) {
    return (
      <p className="text-ui-xs text-destructive">
        This request expired before it was answered — it is denied by default.
      </p>
    );
  }
  if (seconds === null) return null;
  return (
    <p className={cn('text-ui-xs', seconds < 15 ? 'font-medium text-warning' : 'text-muted-foreground')}>
      Expires in {formatRemaining(seconds)}.
    </p>
  );
}

/** Has the request's own deadline passed? Used to stop offering buttons. */
export function isExpired(request: AttentionRequest, now: number): boolean {
  return request.expiresAt !== undefined && request.expiresAt <= now;
}

/**
 * Exception-only lifecycle metadata. Resuming in place and denying-by-default
 * are the natural expectations of an inline prompt, so they are not repeated
 * on every card. This renders only when the lifecycle is *exceptional*:
 * answering starts the next turn, or a deadline is (nearly) running out.
 * The countdown ticks live via `useExpiryCountdown`.
 */
export function CardLifecycleFooter({ request, now }: { request: AttentionRequest; now?: number }) {
  const { expired, seconds } = useAttentionCountdown(request.expiresAt, now === undefined ? {} : { now });
  const turnEnding = request.behaviour === 'turn-ending';
  if (!turnEnding && request.expiresAt === undefined) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      {turnEnding ? (
        <Badge variant="info-subtle" size="sm">
          Starts next turn
        </Badge>
      ) : null}
      {expired ? (
        <span className="text-ui-xs font-medium text-destructive">Expired — denied by default</span>
      ) : seconds === null ? null : (
        <span
          className={cn(
            'text-ui-xs tabular-nums',
            seconds < 15 ? 'font-medium text-warning' : 'text-muted-foreground',
          )}
        >
          Expires in {formatRemaining(seconds)}
        </span>
      )}
    </div>
  );
}

/** Gate helper shared by the dispatcher and any card that needs the full set. */
export function gatesFrom(capabilities: Parameters<typeof gatesFor>[0]): AttentionGates {
  return gatesFor(capabilities);
}
