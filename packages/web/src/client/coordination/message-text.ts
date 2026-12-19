/**
 * Shared pure text helpers for humanizing coordination message bodies and
 * escalation outcomes across activity and lifecycle views.
 */

/** Flattens a multi-line message body into one readable summary without duplicate lines. */
export function summarizeMessageBody(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  const lines: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (lines[lines.length - 1] === line) continue;
    lines.push(line);
  }
  const first = lines[0];
  if (first === undefined) return undefined;
  if (lines.length === 1) return first;
  const rest = lines.slice(1).join(' ');
  if (rest.startsWith(first)) return rest;
  return `${first} · ${rest}`;
}

export type AnswerVerdict = 'approved' | 'denied' | 'answered';

/** Maps common permission/escalation answers to a small semantic verdict. */
export function classifyAnswer(answer: string): AnswerVerdict {
  const normalized = answer.trim().toLowerCase();
  if (
    normalized === 'yes' ||
    normalized === 'true' ||
    normalized === 'ok' ||
    normalized.startsWith('allow') ||
    normalized.includes('approve') ||
    normalized.includes('accept')
  ) {
    return 'approved';
  }
  if (
    normalized === 'no' ||
    normalized === 'false' ||
    normalized === 'cancel' ||
    normalized === 'cancelled' ||
    normalized.startsWith('den') ||
    normalized.startsWith('reject') ||
    normalized.includes('block')
  ) {
    return 'denied';
  }
  return 'answered';
}

/** Formats a clock timestamp as `HH:mm:ss` in local time. */
export function formatClockTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}
