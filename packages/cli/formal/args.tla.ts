/**
 * MODELED — mirrors the strict, descriptor-driven argv parsing rules in
 * `packages/cli/src/cli/args.ts` (`parseArgs`). Production `parseArgs` returns
 * a closure-backed `Args` object (and reads per-command option specs from
 * `cli/registry.ts`); this finite-state subset reproduces the flag/positional
 * decisions for representative per-command option sets (`recall` and `models`).
 *
 * State: `argvCase` selects one representative argv.
 * Bounds: 5 argv cases; per-command option sets for `recall` (repeatable string
 * `query`/`limit`, boolean `json`) and `models` (boolean `refresh`/`json`,
 * string `adapter`); positional order; unknown flag; wrong-command flag.
 * No constraints or symmetry reductions.
 * Exclusions: full descriptor catalogue, all option value forms, help render,
 * command dispatch, per-command validation.
 */
type ArgvCase = 'none' | 'repeat' | 'bool_then_pos' | 'unknown' | 'wrong_command_flag';

interface ParseResult {
  ok: boolean;
  command: string;
  values: Record<string, string | boolean | string[]>;
  positionals: string[];
  errorFlag: string;
  errorCommand: string;
}

let argvCase: ArgvCase = 'none';

export const chooseArgv = (next: ArgvCase) => {
  argvCase = next;
};

const isBooleanOption = (command: string, name: string): boolean =>
  name === 'json' || (command === 'models' && name === 'refresh');

const isStringOption = (command: string, name: string): boolean =>
  command === 'recall' ? name === 'query' || name === 'limit' : command === 'models' && name === 'adapter';

const argvFor = (kind: ArgvCase): string[] => {
  if (kind === 'repeat') return ['recall', '--query', 'a', '--query', 'b', 'file1'];
  if (kind === 'bool_then_pos') return ['recall', '--json', 'file1'];
  if (kind === 'unknown') return ['recall', '--unknown-flag', 'value'];
  if (kind === 'wrong_command_flag') return ['models', '--query', 'x'];
  return [];
};

const parseModeled = (argv: readonly string[]): ParseResult => {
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
    if (isBooleanOption(command, name)) {
      values[name] = true;
      continue;
    }
    if (isStringOption(command, name)) {
      const nextValue = argv[i + 1];
      if (nextValue !== undefined) {
        const existing = values[name];
        values[name] = Array.isArray(existing) ? [...existing, nextValue] : [nextValue];
        i += 1;
      } else {
        values[name] = true;
      }
      continue;
    }
    // Strict per-command parsing rejects unknown and cross-command flags.
    return {
      ok: false,
      command,
      values: {},
      positionals: [],
      errorFlag: name,
      errorCommand: command,
    };
  }
  return { ok: true, command, values, positionals, errorFlag: '', errorCommand: '' };
};

const allOf = (parsed: ParseResult, name: string): string[] => {
  const value = parsed.values[name];
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string');
};
const flagOf = (parsed: ParseResult, name: string): string | undefined => {
  const all = allOf(parsed, name);
  return all.length > 0 ? all[all.length - 1] : undefined;
};
const hasOf = (parsed: ParseResult, name: string): boolean => {
  const value = parsed.values[name];
  return Array.isArray(value) ? value.length > 0 : value !== undefined;
};

export const parsedCommandAndDefault = () => {
  if (argvCase === 'unknown' || argvCase === 'wrong_command_flag') return true;
  const result = parseModeled(argvFor(argvCase));
  if (!result.ok) return false;
  if (argvCase === 'none') return result.command === 'help' && !hasOf(result, 'json');
  return result.command === 'recall' || result.command === 'models';
};

export const repeatFlagReturnsLastAndAllInOrder = () => {
  if (argvCase !== 'repeat') return true;
  const result = parseModeled(argvFor('repeat'));
  return (
    result.ok &&
    flagOf(result, 'query') === 'b' &&
    allOf(result, 'query').join(',') === 'a,b' &&
    result.positionals[0] === 'file1'
  );
};

export const booleanFlagDoesNotSwallowPositional = () => {
  if (argvCase !== 'bool_then_pos') return true;
  const result = parseModeled(argvFor('bool_then_pos'));
  return result.ok && hasOf(result, 'json') && result.positionals[0] === 'file1';
};

export const unknownFlagRejected = () => {
  if (argvCase !== 'unknown') return true;
  const result = parseModeled(argvFor('unknown'));
  return !result.ok && result.errorFlag === 'unknown-flag' && result.errorCommand === 'recall';
};

export const wrongCommandFlagRejected = () => {
  if (argvCase !== 'wrong_command_flag') return true;
  const result = parseModeled(argvFor('wrong_command_flag'));
  return !result.ok && result.errorFlag === 'query' && result.errorCommand === 'models';
};
