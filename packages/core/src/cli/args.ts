/**
 * Argument parsing for the dev CLI.
 *
 * Pure: an argv array in, an `Args` out. Boolean flags are declared, so a value
 * flag can never swallow the positional that follows a boolean one.
 */

/** Flags that take no value. Anything else starting with `--` consumes the next token. */
const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['json', 'refresh', 'status-osc']);

export interface Args {
  /** The subcommand; `help` when none was given. */
  readonly command: string;
  /** The value of `--name <value>`, if present (the last one, when repeated). */
  flag(name: string): string | undefined;
  /** Every value of a repeatable `--name <value>`, in order. */
  all(name: string): string[];
  /** Is `--name` present? */
  has(name: string): boolean;
  /** The nth non-flag argument after the command. */
  positional(index: number): string | undefined;
}

export function parseArgs(argv: readonly string[]): Args {
  const [command = 'help', ...rest] = argv;
  const flags = new Map<string, string | true>();
  const repeated = new Map<string, string[]>();
  const positionals: string[] = [];

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i] as string;
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = rest[i + 1];
    if (BOOLEAN_FLAGS.has(name) || next === undefined || next.startsWith('--')) {
      flags.set(name, true);
    } else {
      flags.set(name, next);
      repeated.set(name, [...(repeated.get(name) ?? []), next]);
      i += 1;
    }
  }

  return {
    command,
    flag(name) {
      const value = flags.get(name);
      return typeof value === 'string' ? value : undefined;
    },
    all: (name) => [...(repeated.get(name) ?? [])],
    has: (name) => flags.has(name),
    positional: (index) => positionals[index],
  };
}
