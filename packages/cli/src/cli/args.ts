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
  wait: { type: 'boolean' },
  unread: { type: 'boolean' },
  status: { type: 'boolean' },
  stop: { type: 'boolean' },
  stat: { type: 'boolean' },
  cascade: { type: 'boolean' },
  steer: { type: 'boolean' },
  queue: { type: 'boolean' },
  'no-wait': { type: 'boolean' },
  'task-stdin': { type: 'boolean' },
  'include-dirty': { type: 'boolean' },
  'wake-parent': { type: 'boolean' },
  'keep-conflict': { type: 'boolean' },
  'keep-worktree': { type: 'boolean' },
  'allow-spawn': { type: 'boolean' },
  'explicit-settle': { type: 'boolean' },
  'no-wake': { type: 'boolean' },
  'no-ack': { type: 'boolean' },
  discover: { type: 'boolean' },
  all: { type: 'boolean' },
  create: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  disable: { type: 'boolean' },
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
  'after-seq': { type: 'string', multiple: true },
  types: { type: 'string', multiple: true },
  subject: { type: 'string', multiple: true },
  timeout: { type: 'string', multiple: true },
  thread: { type: 'string', multiple: true },
  options: { type: 'string', multiple: true },
  answer: { type: 'string', multiple: true },
  detail: { type: 'string', multiple: true },
  outcome: { type: 'string', multiple: true },
  summary: { type: 'string', multiple: true },
  artifact: { type: 'string', multiple: true },
  strategy: { type: 'string', multiple: true },
  'idle-ttl': { type: 'string', multiple: true },
  'max-depth': { type: 'string', multiple: true },
  'max-turns': { type: 'string', multiple: true },
  'max-concurrent': { type: 'string', multiple: true },
  'turn-timeout': { type: 'string', multiple: true },
  'idempotency-key': { type: 'string', multiple: true },
  exclude: { type: 'string', multiple: true },
  meta: { type: 'string', multiple: true },
  data: { type: 'string', multiple: true },
  value: { type: 'string', multiple: true },
  prefix: { type: 'string', multiple: true },
  'depends-on': { type: 'string', multiple: true },
  'on-dep-failure': { type: 'string', multiple: true },
  'from-participant': { type: 'string', multiple: true },
  'base-ref': { type: 'string', multiple: true },
  inspect: { type: 'string', multiple: true },
  subjects: { type: 'string', multiple: true },
  mode: { type: 'string', multiple: true },
  'expected-version': { type: 'string', multiple: true },
  'run-kind': { type: 'string', multiple: true },
  state: { type: 'string', multiple: true },
  role: { type: 'string', multiple: true },
  name: { type: 'string', multiple: true },
  workspace: { type: 'string', multiple: true },
  task: { type: 'string', multiple: true },
  parent: { type: 'string', multiple: true },
  effort: { type: 'string', multiple: true },
  cost: { type: 'string', multiple: true },
  capabilities: { type: 'string', multiple: true },
  'good-for': { type: 'string', multiple: true },
  'avoid-for': { type: 'string', multiple: true },
  title: { type: 'string', multiple: true },
  priority: { type: 'string', multiple: true },
  scope: { type: 'string', multiple: true },
  for: { type: 'string', multiple: true },
  profile: { type: 'string', multiple: true },
  'max-cost': { type: 'string', multiple: true },
  'max-child-cost': { type: 'string', multiple: true },
  root: { type: 'string', multiple: true },
  option: { type: 'string', multiple: true },
  reason: { type: 'string', multiple: true },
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
