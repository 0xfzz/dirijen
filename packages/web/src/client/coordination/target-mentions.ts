/**
 * Where a prompt's delegation targets already appear in its visible prose, so a
 * target is drawn once: inline where the sentence names it, otherwise in the
 * context strip above the bubble.
 */

import { buildPromptReference, type MessageCoordinationTarget, tokenPattern } from '@dirijen/web-sdk';

export interface CoordinationTargetSpan {
  readonly start: number;
  readonly end: number;
  readonly target: MessageCoordinationTarget;
}

/**
 * The two spellings a prompt can carry: the composer's `@spawn:`/`@agent:` token
 * (optimistic bubble) and the bare label the server rewrites it to.
 */
function mentionForms(target: MessageCoordinationTarget): readonly string[] {
  const token = buildPromptReference({
    kind: target.kind,
    label: target.label,
    profileId: target.profileId,
    sessionId: target.sessionId,
  })?.token;
  return [token, target.label.trim()].filter((form): form is string => form !== undefined && form !== '');
}

/** Non-overlapping mentions in reading order; the longest wins at a shared start. */
export function findCoordinationTargetSpans(
  text: string,
  targets: readonly MessageCoordinationTarget[],
): CoordinationTargetSpan[] {
  const candidates = targets.flatMap((target) =>
    mentionForms(target).flatMap((form) =>
      Array.from(text.matchAll(tokenPattern(form)), (match) => ({
        start: match.index,
        end: match.index + form.length,
        target,
      })),
    ),
  );
  // A label preceded by `:` or `/` is part of another token or a path.
  const standalone = candidates.filter(({ start }) => !/[:/]/.test(text.charAt(start - 1)));
  standalone.sort((a, b) => (a.start !== b.start ? a.start - b.start : b.end - a.end));
  let cursor = 0;
  return standalone.filter((span) => {
    if (span.start < cursor) return false;
    cursor = span.end;
    return true;
  });
}

/** Targets the visible prose never names, which therefore still need a strip chip. */
export function coordinationTargetsNotInText(
  text: string,
  targets: readonly MessageCoordinationTarget[],
  textHidden = false,
): readonly MessageCoordinationTarget[] {
  if (textHidden) return targets;
  const inline = new Set(findCoordinationTargetSpans(text, targets).map((span) => span.target.referenceId));
  return targets.filter((target) => !inline.has(target.referenceId));
}
