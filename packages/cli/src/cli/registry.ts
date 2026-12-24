/**
 * Pure CLI/agent command registry and dispatch rules (sourced by `cli.ts`,
 * `cli/agent.ts`, `cli/commands.ts`): exact command-name tables and safe lookup
 * that rejects inherited `Object.prototype` keys.
 */
export const CLI_COMMAND_NAMES = [
  'adapters',
  'run',
  'models',
  'model',
  'sessions',
  'recall',
  'read',
  'skills',
  'attention',
  'answer',
  'agent',
  'conformance',
  'policy',
] as const;

export const AGENT_COMMAND_NAMES = [
  'guide',
  'run',
  'state',
  'channel',
  'catalog',
  'spawn',
  'attach',
  'cancel',
  'progress',
  'report',
  'event',
  'events',
  'wait',
  'send',
  'ask',
  'reply',
  'inbox',
  'status',
  'diff',
  'integrate',
  'daemon',
] as const;

export type AgentDispatchDecision = 'help' | 'unknown_help' | 'run';

/** Safe command lookup: own properties only, so `constructor`/`__proto__` never dispatch. */
export function lookupCommand<T>(
  table: Readonly<Record<string, T>>,
  name: string | undefined,
): T | undefined {
  if (name === undefined) return undefined;
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** Decide what `dirijen agent <name>` does from the requested subcommand. */
export function agentDispatchDecision(name: string | undefined): AgentDispatchDecision {
  if (name === undefined || name === 'help') return 'help';
  return (AGENT_COMMAND_NAMES as readonly string[]).includes(name) ? 'run' : 'unknown_help';
}
