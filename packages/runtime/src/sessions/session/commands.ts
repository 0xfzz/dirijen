/**
 * The few things the runtime has to know about commands. A harness runs `/name`
 * only when it opens a turn's prompt, so a command must arrive there unchanged.
 */
import { type Command, DirijenError, type PromptOpts } from '@dirijen/protocol';

/** Does this prompt invoke a command? A path such as `/tmp/x` is prose. */
export const isSlashCommand = (prompt: string): boolean => /^\/[A-Za-z][\w:.-]*(\s|$)/.test(prompt.trim());

/**
 * Steered into a running turn, a command would reach the model as prose, so it
 * waits for its own turn instead.
 */
export const onBusyFor = <T extends string | undefined>(prompt: string, onBusy: T): T | 'queue' =>
  onBusy === 'steer' && isSlashCommand(prompt) ? 'queue' : onBusy;

/** The same rule applied to a prompt's options. */
export const commandPromptOpts = (prompt: string, opts: PromptOpts): PromptOpts =>
  opts.onBusy !== undefined && onBusyFor(prompt, opts.onBusy) !== opts.onBusy
    ? { ...opts, onBusy: 'queue' }
    : opts;

export function assertSteerable(text: string): void {
  if (!isSlashCommand(text)) return;
  throw new DirijenError(
    'INVALID_STATE',
    'a command cannot be steered into a running turn',
    'Send it with onBusy: "queue" to run it after this turn.',
  );
}

const COMPACT: Command = { name: 'compact', description: 'Summarise the conversation to free context space' };

/** A harness that compacts offers `/compact`, whether or not its own catalogue lists it. */
export function withCompactCommand(commands: Command[], compacts: boolean | undefined): Command[] {
  if (!compacts || commands.some((command) => command.name === COMPACT.name)) return commands;
  return [...commands, COMPACT];
}
