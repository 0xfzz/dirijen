/**
 * Argument parsing for the dev CLI, backed by `node:util` `parseArgs`.
 *
 * Pure: an argv array in, an `Args` out. Boolean and string flags are declared
 * explicitly so a boolean flag can never swallow the positional after it.
 */
import { parseArgs as parseNodeArgs } from 'node:util';

const CLI_OPTIONS = {
  json: { type: 'boolean' },
  refresh: { type: 'boolean' },
  compact: { type: 'boolean' },
  start: { type: 'boolean' },
  global: { type: 'boolean' },
  stdin: { type: 'boolean' },
  adapter: { type: 'string', multiple: true },
  cwd: { type: 'string', multiple: true },
  'state-dir': { type: 'string', multiple: true },
  model: { type: 'string', multiple: true },
  permission: { type: 'string', multiple: true },
  policy: { type: 'string', multiple: true },
  agent: { type: 'string', multiple: true },
  kind: { type: 'string', multiple: true },
  tool: { type: 'string', multiple: true },
  command: { type: 'string', multiple: true },
  to: { type: 'string', multiple: true },
  goal: { type: 'string', multiple: true },
  session: { type: 'string', multiple: true },
  file: { type: 'string', multiple: true },
  query: { type: 'string', multiple: true },
  limit: { type: 'string', multiple: true },
  snippets: { type: 'string', multiple: true },
  tail: { type: 'string', multiple: true },
  'max-chars': { type: 'string', multiple: true },
  format: { type: 'string', multiple: true },
  view: { type: 'string', multiple: true },
  grep: { type: 'string', multiple: true },
  lines: { type: 'string', multiple: true },
  'max-tokens': { type: 'string', multiple: true },
} as const;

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
  const { values, positionals } = parseNodeArgs({
    args: [...rest],
    options: CLI_OPTIONS,
    strict: false,
    allowPositionals: true,
  });

  const all = (name: string): string[] => {
    const raw = (values as Record<string, unknown>)[name];
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is string => typeof item === 'string');
  };

  return {
    command,
    flag(name) {
      const list = all(name);
      return list.length > 0 ? list[list.length - 1] : undefined;
    },
    all,
    has(name) {
      const raw = (values as Record<string, unknown>)[name];
      return Array.isArray(raw) ? raw.length > 0 : raw !== undefined;
    },
    positional: (index) => positionals[index],
  };
}
