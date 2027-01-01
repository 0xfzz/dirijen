/**
 * `/compact` typed as a prompt, for harnesses that run compaction through a call of
 * their own and would hand the text to the model. Returns the instructions after it
 * (possibly empty), or `undefined` when the prompt is not the command.
 */
export function compactCommandInput(prompt: string): string | undefined {
  const match = /^\/compact(?:\s+([\s\S]*))?$/i.exec(prompt.trim());
  return match === null ? undefined : (match[1]?.trim() ?? '');
}
