/**
 * MODELED — mirrors the argv parsing rules in `packages/cli/src/cli/args.ts`
 * (`parseArgs`). The module imports under TLA-ts, but calling `parseArgs` hits
 * TLA-ts's assertion that it cannot run Node's `util.parseArgs` (`node:util`
 * parseArgs is unmodeled), so this subset reproduces the flag/positional
 * behavior for the modeled options.
 *
 * State: `argvCase` selects one representative argv.
 * Bounds: 4 argv cases; one repeatable string option (`query`); boolean (`json`).
 * No constraints or symmetry reductions.
 * Exclusions: full option catalogue, command dispatch, per-command validation.
 */
type ArgvCase = 'none' | 'repeat' | 'bool_then_pos' | 'unknown';

interface ParsedArgs {
  command: string;
  values: Record<string, string | boolean | string[]>;
  positionals: string[];
}

let argvCase: ArgvCase = 'none';

export const chooseArgv = (next: ArgvCase) => {
  argvCase = next;
};

const BOOLEAN_FLAGS = new Set(['json', 'refresh', 'compact', 'wait', 'all']);
const REPEAT_FLAGS = new Set(['query', 'model', 'file', 'to']);

const argvFor = (kind: ArgvCase): string[] => {
  if (kind === 'repeat') return ['recall', '--query', 'a', '--query', 'b', 'file1'];
  if (kind === 'bool_then_pos') return ['recall', '--json', 'file1'];
  if (kind === 'unknown') return ['recall', '--unknown-flag', 'value'];
  return [];
};

const parseModeled = (argv: readonly string[]): ParsedArgs => {
  const command = argv[0] ?? 'help';
  const values: Record<string, string | boolean | string[]> = {};
  const positionals: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const name = token.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      values[name] = true;
      continue;
    }
    if (REPEAT_FLAGS.has(name)) {
      const nextValue = argv[i + 1];
      if (nextValue !== undefined) {
        const existing = values[name];
        values[name] = Array.isArray(existing) ? [...existing, nextValue] : [nextValue];
        i += 1;
      }
      continue;
    }
    // node:util parseArgs with strict:false records an unknown option as boolean true.
    values[name] = true;
  }
  return { command, values, positionals };
};

const allOf = (parsed: ParsedArgs, name: string): string[] => {
  const value = parsed.values[name];
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string');
};
const flagOf = (parsed: ParsedArgs, name: string): string | undefined => {
  const all = allOf(parsed, name);
  return all.length > 0 ? all[all.length - 1] : undefined;
};
const hasOf = (parsed: ParsedArgs, name: string): boolean => {
  const value = parsed.values[name];
  return Array.isArray(value) ? value.length > 0 : value !== undefined;
};

export const parsedCommandAndDefault = () => {
  const args = parseModeled(argvFor(argvCase));
  if (argvCase === 'none') return args.command === 'help' && !hasOf(args, 'json');
  return args.command === 'recall';
};

export const repeatFlagReturnsLastAndAllInOrder = () => {
  if (argvCase !== 'repeat') return true;
  const args = parseModeled(argvFor('repeat'));
  return (
    flagOf(args, 'query') === 'b' &&
    allOf(args, 'query').join(',') === 'a,b' &&
    args.positionals[0] === 'file1'
  );
};

export const booleanFlagDoesNotSwallowPositional = () => {
  if (argvCase !== 'bool_then_pos') return true;
  const args = parseModeled(argvFor('bool_then_pos'));
  return hasOf(args, 'json') && args.positionals[0] === 'file1';
};

export const unknownFlagTolerated = () => {
  if (argvCase !== 'unknown') return true;
  const args = parseModeled(argvFor('unknown'));
  return args.command === 'recall' && hasOf(args, 'unknown-flag') && args.positionals[0] === 'value';
};
