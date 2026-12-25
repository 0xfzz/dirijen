/**
 * Synthetic prompt text the server substitutes when the user's actual prompt is
 * carried entirely by structured attachments/references/coordination targets.
 * The fold reconciles optimistic local echoes against these markers.
 */
export const SYNTHETIC_PROMPT_TEXTS = [
  'See attached.',
  'See referenced session.',
  'See referenced context.',
  'See delegation mentions.',
  'See delegation targets.',
] as const;

const SYNTHETIC_PROMPT_TEXT_SET: ReadonlySet<string> = new Set(SYNTHETIC_PROMPT_TEXTS);

export function isSyntheticPromptText(text: string): boolean {
  return SYNTHETIC_PROMPT_TEXT_SET.has(text.trim());
}
