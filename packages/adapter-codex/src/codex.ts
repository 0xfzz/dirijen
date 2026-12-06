/**
 * Codex — a TypeScript adapter spec.
 *
 * Event shapes are from real captures (ch. 2 §2.2). The resume form
 * (`codex exec --json resume <id>`) is **not** live-verified; `codex app-server` is
 * the right long-lived transport and is deliberately left to a bespoke adapter,
 * since it is a different protocol from `exec`.
 */
import { type ExecAdapterSpec, get, type Line, num, str } from '@dirijen/exec';
import { listCodexMcpServers } from './codex-mcp.ts';

const item = (line: Line): unknown => get(line, 'item');
const itemType = (line: Line): unknown => get(item(line), 'type');

const commandStringOf = (line: Line): string | undefined => {
  const raw = get(item(line), 'command');
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const parts = raw.filter((v): v is string => typeof v === 'string');
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
};

const commandResultStatus = (line: Line): 'ok' | 'failed' | 'declined' => {
  const status = str(get(item(line), 'status'));
  if (status === 'declined' || status === 'cancelled') return 'declined';
  const exitCode = num(get(item(line), 'exit_code')) ?? num(get(item(line), 'exitCode'));
  if (status === 'failed' || (exitCode !== undefined && exitCode !== 0)) return 'failed';
  return 'ok';
};

const commandResultOf = (line: Line): { exitCode?: number; output?: string } | undefined => {
  const exitCode = num(get(item(line), 'exit_code')) ?? num(get(item(line), 'exitCode'));
  const output = str(get(item(line), 'aggregated_output')) ?? str(get(item(line), 'aggregatedOutput'));
  if (exitCode === undefined && output === undefined) return undefined;
  return {
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(output !== undefined ? { output } : {}),
  };
};

export const codexSpec: ExecAdapterSpec = {
  id: 'codex',
  name: 'Codex',
  homepage: 'https://github.com/openai/codex',
  tier: 'T1',

  probe: {
    binary: 'codex',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
  },

  // mcp is NOT claimed: `codex exec` takes MCP servers through config only, with
  // no launch flag, so there is nothing we could deliver.
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: ['codex', 'exec', '--json'],
    // `codex exec --json` reads the prompt from stdin when piped.
    prompt: { via: 'stdin' },
    // A literal subcommand, not a flag: `codex exec --json resume <id>`.
    resume: { value: 'resume' },
    model: { flag: '--model' },
    addDir: { flag: '--add-dir', repeat: true },
    attach: { flag: '--image', repeat: true },
    // `--output-schema` takes a PATH to a JSON file, not inline JSON. Passing
    // the schema text made every structured turn fail.
    outputSchema: { flag: '--output-schema', file: 'json' },
    // `codex exec fork <id>` branches a conversation, like `resume` continues one.
    fork: { value: 'fork' },
  },

  rules: [
    {
      event: 'session.started',
      when: (l) => l.type === 'thread.started',
      set: { sessionId: (l) => str(l.thread_id) },
    },
    {
      event: 'text.delta',
      when: (l) => l.type === 'item.completed' && itemType(l) === 'agent_message',
      set: { text: (l) => str(get(item(l), 'text')) },
    },
    {
      event: 'tool.call',
      when: (l) => l.type === 'item.started' && itemType(l) === 'command_execution',
      set: {
        id: (l) => str(get(item(l), 'id')),
        name: () => 'shell',
        input: (l) => {
          const command = commandStringOf(l);
          return command === undefined ? undefined : { command };
        },
        title: (l) => commandStringOf(l),
        kind: () => 'execute',
      },
    },
    {
      event: 'tool.result',
      when: (l) => l.type === 'item.completed' && itemType(l) === 'command_execution',
      set: {
        id: (l) => str(get(item(l), 'id')),
        status: (l) => commandResultStatus(l),
        result: (l) => commandResultOf(l),
        name: () => 'shell',
        kind: () => 'execute',
        input: (l) => {
          const command = commandStringOf(l);
          return command === undefined ? undefined : { command };
        },
        title: (l) => commandStringOf(l),
      },
    },
    {
      event: 'error',
      when: (l) => l.type === 'turn.failed',
      set: { message: (l) => str(get(l, 'error', 'message')) ?? 'codex reported a failed turn' },
    },
    {
      event: 'turn.completed',
      when: (l) => l.type === 'turn.completed',
      set: { stopReason: () => 'end_turn' },
    },
  ],

  // exec mode has no approval channel — approvals need `app-server`.
  attention: { structured: false, onNoAnswer: 'deny', policyBinding: true },
  mcpServers: listCodexMcpServers,

  permissions: {
    flag: '--sandbox',
    modes: {
      ask: 'read-only',
      'accept-edits': 'workspace-write',
      bypass: 'danger-full-access',
    },
  },

  auth: {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },

  // The harness authenticates itself; we never touch its credentials.
  login: { argv: ['codex', 'login'] },
};
