/**
 * What sending a draft with delegate chips means. This chat's agent gets the
 * message, does its own part, and hands each named chat a task it writes itself.
 */
import { cutReferenceToken, type PromptReference } from '@dirijen/web-sdk';

export type DelegationSendPlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'blocked'; readonly message: string }
  | { readonly kind: 'delegate' };

export function isDelegateReference(reference: PromptReference): boolean {
  return reference.kind === 'agent-session' && reference.sessionId !== undefined;
}

/** Why this chat's harness cannot hand a task over; `null` when it can, or is not known yet. */
export function handOverRefusal(
  adapter: { readonly capabilities: { readonly mcp?: boolean } } | null | undefined,
): string | null {
  // Short, and without the harness name: a drop zone cuts a long line off.
  return adapter == null || adapter.capabilities.mcp === true ? null : 'This agent has no Dirijen tools';
}

export function planDelegationSend(
  text: string,
  references: readonly PromptReference[],
  refusal: string | null = null,
): DelegationSendPlan {
  const chips = references.filter(isDelegateReference);
  if (chips.length === 0) return { kind: 'none' };
  if (refusal !== null) return { kind: 'blocked', message: `${refusal}, so it cannot delegate` };
  const task = chips.reduce((rest, chip) => cutReferenceToken(rest, chip, rest.length).text, text).trim();
  return task === '' ? { kind: 'blocked', message: 'Write what to do' } : { kind: 'delegate' };
}

/** Tell the host these chats are to be handed a task, not attached to a run. */
export function markHandOvers(references: readonly PromptReference[]): PromptReference[] {
  return references.map((reference) =>
    isDelegateReference(reference)
      ? { ...reference, data: { ...reference.data, handOver: true } }
      : reference,
  );
}
