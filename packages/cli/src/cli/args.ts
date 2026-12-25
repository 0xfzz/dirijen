/**
 * Strict, descriptor-driven argument parsing for the CLI.
 *
 * Each command's option specs come from its descriptor in `registry.ts`; the
 * parser never keeps a parallel flag table. Unknown flags and missing/invalid
 * flag values throw clear usage errors instead of being silently accepted.
 */
import { CLI_COMMAND_SPECS, type CommandSpec, commandSpecFor, type OptionSpec } from './registry.ts';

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

export interface ParseArgsOptions {
  /** Descriptor specs to parse against; defaults to the built-in CLI registry. */
  readonly commands?: readonly CommandSpec[];
}

interface ParsedTokens {
  readonly positionals: string[];
  readonly present: Set<string>;
  readonly values: Map<string, string[]>;
}

function parseTokens(
  tokens: readonly string[],
  options: ReadonlyMap<string, OptionSpec>,
  label: string,
): ParsedTokens {
  const positionals: string[] = [];
  const present = new Set<string>();
  const values = new Map<string, string[]>();
  let afterSeparator = false;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (afterSeparator) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      afterSeparator = true;
      continue;
    }
    if (token === '-h' || token === '--help') {
      present.add('help');
      continue;
    }
    if (!token.startsWith('-') || token === '-') {
      positionals.push(token);
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`unknown flag '${token}' for 'dirijen ${label}' (see dirijen --help)`);
    }

    const equals = token.indexOf('=');
    const name = equals === -1 ? token.slice(2) : token.slice(2, equals);
    const inlineValue = equals === -1 ? undefined : token.slice(equals + 1);
    const flagLabel = `--${name}`;
    const option = options.get(name);
    if (option === undefined) {
      throw new Error(`unknown flag '${flagLabel}' for 'dirijen ${label}' (see dirijen --help)`);
    }

    if (option.type === 'boolean') {
      if (inlineValue !== undefined) {
        throw new Error(`flag '${flagLabel}' does not take a value for 'dirijen ${label}'`);
      }
      present.add(option.name);
      continue;
    }

    let value = inlineValue;
    if (value === undefined) {
      const next = tokens[index + 1];
      if (next === undefined) {
        // Preserve the long-standing "trailing value flag is present" behavior.
        present.add(option.name);
        continue;
      }
      if (next === '--' || next.startsWith('--')) {
        throw new Error(`flag '${flagLabel}' requires a value for 'dirijen ${label}'`);
      }
      value = next;
      index += 1;
    }
    present.add(option.name);
    const list = values.get(option.name) ?? [];
    list.push(value);
    values.set(option.name, list);
  }

  return { positionals, present, values };
}

function optionMapFor(spec: CommandSpec | undefined): ReadonlyMap<string, OptionSpec> {
  const byName = new Map<string, OptionSpec>();
  for (const option of spec?.options ?? []) byName.set(option.name, option);
  return byName;
}

export function parseArgs(argv: readonly string[], parseOptions: ParseArgsOptions = {}): Args {
  const commands = parseOptions.commands ?? CLI_COMMAND_SPECS;
  const [first = 'help', ...afterFirst] = argv;
  let command = first;
  const rest = afterFirst;
  if (first === '--help' || first === '-h') {
    command = 'help';
  } else if (first.startsWith('-')) {
    throw new Error(`unknown flag '${first}' (see dirijen --help)`);
  }
  const spec = commandSpecFor(command, commands);
  const parsed = parseTokens(rest, optionMapFor(spec), command);

  const subcommands = spec?.subcommands;
  const subcommandName = parsed.positionals[0];
  if (subcommands !== undefined && subcommandName !== undefined) {
    const subcommand = commandSpecFor(subcommandName, subcommands);
    if (subcommand !== undefined) {
      const allowed = new Set(subcommand.options.map((option) => option.name));
      allowed.add('help');
      for (const used of parsed.present) {
        if (!allowed.has(used)) {
          throw new Error(
            `unknown flag '--${used}' for 'dirijen ${command} ${subcommandName}' (see dirijen --help)`,
          );
        }
      }
    }
  }

  return {
    command,
    flag(name) {
      const list = parsed.values.get(name);
      return list !== undefined && list.length > 0 ? list[list.length - 1] : undefined;
    },
    all(name) {
      return [...(parsed.values.get(name) ?? [])];
    },
    has(name) {
      return parsed.present.has(name);
    },
    positional: (index) => parsed.positionals[index],
  };
}
