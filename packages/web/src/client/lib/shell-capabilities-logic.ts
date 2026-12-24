/**
 * Pure capability planning for `shell/use-shell-capabilities.ts`.
 *
 * The shell's `openSessionsInSplit` capability filters missing sessions,
 * routes a single hit to one pane, and caps multi-open at the workspace pane
 * member limit.
 */
import { MAX_WORKSPACE_PANE_SESSIONS } from '@dirijen/web-sdk';

export type OpenSessionsInSplitPlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'single'; readonly sessionId: string }
  | {
      readonly kind: 'create';
      readonly sessionIds: string[];
      readonly limited: boolean;
    };

export function planOpenSessionsInSplit(
  sessionIds: readonly string[],
  validSessionIds: ReadonlySet<string>,
  maxSessions = MAX_WORKSPACE_PANE_SESSIONS,
): OpenSessionsInSplitPlan {
  const valid = sessionIds.filter((id) => validSessionIds.has(id));
  if (valid.length === 0) return { kind: 'none' };
  if (valid.length === 1) return { kind: 'single', sessionId: valid[0] as string };
  const limited = valid.slice(0, maxSessions);
  return { kind: 'create', sessionIds: limited, limited: valid.length > maxSessions };
}
