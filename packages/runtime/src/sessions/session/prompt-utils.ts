/**
 * Prompt/steer outbound text validation and recall-context prefix assembly.
 */
import { DirijenError } from '@dirijen/protocol';
import { isSlashCommand } from './commands.ts';

export type OutboundTextKind = 'prompt' | 'steer';

/** Reject empty/blank text and NUL bytes consistently for prompt and steer. */
export function validateOutboundText(text: string, kind: OutboundTextKind): void {
  const noun = kind === 'prompt' ? 'prompt' : 'steer text';
  if (!text.trim()) throw new DirijenError('INVALID_STATE', `${noun} is empty`);
  if (text.includes('\0')) {
    throw new DirijenError('INVALID_STATE', `${noun} contains a NUL byte`, `Remove \\0 from the ${noun}.`);
  }
}

/**
 * Assemble recall/reference context blocks around an outbound prompt. Context goes in
 * front, except for a command: a harness only runs `/name` when it comes first, so
 * there the context follows it, as the command's input.
 */
export function composeOutboundPrompt(
  text: string,
  blocks: ReadonlyArray<string | undefined>,
): { readonly context: string; readonly text: string } {
  const context = blocks
    .filter((block): block is string => typeof block === 'string' && block.trim() !== '')
    .join('\n\n');
  if (context === '') return { context, text };
  const ordered = isSlashCommand(text) ? [text.trim(), context] : [context, text];
  return { context, text: ordered.join('\n\n') };
}
