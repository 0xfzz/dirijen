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

/**
 * Build the prompt text that invokes a command: `/name input`, as one text block.
 *
 * Pure, and the only place the convention is written down. A UI building
 * `/web foo` by hand while a script builds `/web  foo` is exactly the drift this
 * function exists to prevent.
 */
export function formatCommand(command: Command | string, input?: string): string {
  const name = typeof command === 'string' ? command : command.name;
  const trimmed = input?.trim();
  return trimmed ? `/${name} ${trimmed}` : `/${name}`;
}

/**
 * Read `/name rest` back — what a client does to highlight or complete a command.
 *
 * Returns the parsed name and its input; deciding whether that name is a command
 * the agent actually advertised is the caller's job, because text naming an
 * unadvertised command is an ordinary prompt.
 *
 * The name must be followed by whitespace or the end of the text block, so
 * `/webfoo` parses as `webfoo` — not as `web` with input `foo`. Getting this
 * wrong makes a command appear to match a prompt
 * that does not invoke it.
 */
export function parseCommand(text: string): { name: string; input: string } | null {
  const match = /^\/(\S+)(?:[ \t]+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const name = match[1];
  if (!name || !isCommandName(name)) return null;
  return { name, input: (match[2] ?? '').trim() };
}

/** Is this prompt text an invocation of one of the advertised commands? */
export function commandIn(text: string, commands: readonly Command[]): Command | null {
  const parsed = parseCommand(text);
  if (!parsed) return null;
  return commands.find((command) => command.name === parsed.name) ?? null;
}
