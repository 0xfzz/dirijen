/**
 * Slash commands — the reusable prompt surface every harness has.
 *
 * A command is deliberately NOT a second kind of turn: it runs as part of an
 * ordinary prompt. The client puts `/name` at the start of the prompt text and
 * the agent decides what it means. So core
 * models a command as **metadata plus a text convention**, never as a new
 * execution path — which is what keeps `sessions.prompt()` the only way to start
 * work, for a command and for prose alike.
 *
 * The catalogue belongs to the HARNESS, not to us: it is advertised at session
 * setup and may change mid-session, so a consumer reads it from the session (or
 * from the `commands` event), never from the adapter.
 *
 * How a harness advertises its catalogue is its wrapper's problem; the wrapper
 * emits the `commands` event.
 */

/** What a command expects after its name. Only free text, today. */
export interface CommandInput {
  /** Plain-text hint, shown before the user has typed anything. */
  hint?: string;
}

export interface Command {
  /** The name WITHOUT the leading slash: `web`, `test`, `plan`. */
  name: string;
  /** Human-readable. May contain Markdown. */
  description: string;
  /** Absent when the command takes no input. */
  input?: CommandInput;
}

/**
 * A command name carries no whitespace.
 *
 * That is not cosmetic: the name is what makes `/web foo` parseable as a command
 * plus input at all, so a name with a space in it could never be invoked.
 */
export const isCommandName = (name: string): boolean => name.length > 0 && !/\s/.test(name);

/** Keep only well-formed entries: a nameless command cannot be invoked. */
export const validCommands = (commands: readonly Command[]): Command[] =>
  commands.filter((command) => isCommandName(command.name));
