/**
 * Pure policy for turning how a harness turn ended into a participant outcome.
 *
 * Kept free of I/O so the rules can be property-tested: which stop reasons fail
 * a participant, which error events are fatal, and how partial output is kept.
 */

import type { ParticipantReport } from '../types.ts';

export type TurnEndVerdict = 'complete' | 'cut_off' | 'refused';

/** Stop reasons where the model did not finish the work it was given. */
const CUT_OFF_STOP_REASONS: ReadonlySet<string> = new Set(['max_tokens', 'max_turn_requests']);
const REFUSED_STOP_REASONS: ReadonlySet<string> = new Set(['refusal']);

export function classifyStopReason(stopReason: string): TurnEndVerdict {
  if (CUT_OFF_STOP_REASONS.has(stopReason)) return 'cut_off';
  if (REFUSED_STOP_REASONS.has(stopReason)) return 'refused';
  return 'complete';
}

/**
 * A harness reports non-fatal problems with `fatal: false` and keeps going.
 * An error that does not say otherwise is treated as fatal, so adapters that omit
 * the flag keep their existing behaviour.
 */
export function isFatalTurnError(event: { readonly fatal?: boolean | undefined }): boolean {
  return event.fatal !== false;
}

/** Keep the last `maxChars` characters; the end of an answer is the part that matters. */
export function tailChars(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
}

/** Append `addition` to a rolling buffer that never exceeds `maxChars`, keeping the newest text. */
export function appendTail(previous: string, addition: string, maxChars: number): string {
  return tailChars(previous + addition, maxChars);
}

/**
 * Report for a turn that ended early. The outcome is `failed` so dependents stop,
 * while the partial output stays attached for a person or a re-prompt to use.
 */
export function earlyEndReport(
  verdict: Exclude<TurnEndVerdict, 'complete'>,
  stopReason: string,
  partial: string,
  maxChars: number,
): ParticipantReport {
  const headline =
    verdict === 'refused'
      ? `Turn refused (${stopReason}); no usable answer.`
      : `Turn cut off (${stopReason}) before finishing.`;
  const body = partial.trim();
  const prefix = `${headline}\n\nPartial output:\n`;
  const room = maxChars - prefix.length;
  // The headline always survives; only the oldest partial text is dropped.
  const summary = body === '' || room <= 0 ? tailChars(headline, maxChars) : prefix + tailChars(body, room);
  return { outcome: 'failed', summary };
}
