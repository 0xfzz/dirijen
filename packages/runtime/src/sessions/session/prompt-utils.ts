/**
 * Prompt/steer outbound text validation and recall-context prefix assembly.
 */
import { DirijenError } from '@dirijen/protocol';

export type OutboundTextKind = 'prompt' | 'steer';

/** Reject empty/blank text and NUL bytes consistently for prompt and steer. */
export function validateOutboundText(text: string, kind: OutboundTextKind): void {
  const noun = kind === 'prompt' ? 'prompt' : 'steer text';
  if (!text.trim()) throw new DirijenError('INVALID_STATE', `${noun} is empty`);
  if (text.includes('\0')) {
    throw new DirijenError('INVALID_STATE', `${noun} contains a NUL byte`, `Remove \\0 from the ${noun}.`);
  }
}

/** Assemble recall/reference context blocks in front of an outbound prompt. */
export function composeOutboundPrompt(
  text: string,
  blocks: ReadonlyArray<string | undefined>,
): { readonly prefix: string; readonly text: string } {
  const prefix = blocks
    .filter((block): block is string => typeof block === 'string' && block.trim() !== '')
    .join('\n\n');
  return { prefix, text: prefix !== '' ? `${prefix}\n\n${text}` : text };
}
